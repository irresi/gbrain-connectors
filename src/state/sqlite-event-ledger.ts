import { Database } from "bun:sqlite";
import { chmodSync, existsSync, rmSync } from "node:fs";

export type EventEnvelope = {
  eventId: string;
  connectorId: string;
  accountId: string;
  userId: string;
  targetSourceId: string;
  objectType: string;
  externalId: string;
  observedAt: string;
  payloadDigest: string;
};

export type LedgerState =
  | "pending"
  | "delivering"
  | "retryable_failed"
  | "committed";

export type LedgerEvent = EventEnvelope & {
  state: LedgerState;
  attempts: number;
  failureCode: string | null;
};

export type Admission =
  | { status: "accepted" }
  | { status: "duplicate" }
  | { status: "conflict" };

type EventRow = {
  event_id: string;
  connector_id: string;
  account_id: string;
  user_id: string;
  target_source_id: string;
  object_type: string;
  external_id: string;
  observed_at: string;
  payload_digest: string;
  state: LedgerState;
  attempts: number;
  failure_code: string | null;
  created_at: string;
  updated_at: string;
};

export class SqliteEventLedger {
  readonly #database: Database;
  readonly #path: string;
  #closed = false;

  constructor(path: string) {
    this.#path = path;
    this.#database = new Database(path, { create: true, strict: true });
    this.#database.exec("PRAGMA journal_mode = WAL;");
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS inbox_events (
        event_id TEXT PRIMARY KEY,
        connector_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        target_source_id TEXT NOT NULL,
        object_type TEXT NOT NULL,
        external_id TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        state TEXT NOT NULL CHECK (
          state IN ('pending', 'delivering', 'retryable_failed', 'committed')
        ),
        attempts INTEGER NOT NULL DEFAULT 0,
        failure_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.#upgradeLegacySchemaOrFail();
    if (path !== ":memory:") {
      for (const suffix of ["", "-shm", "-wal"]) {
        const databasePath = `${path}${suffix}`;
        if (existsSync(databasePath)) chmodSync(databasePath, 0o600);
      }
    }
  }

  #upgradeLegacySchemaOrFail(): void {
    const columns = this.#database
      .query("PRAGMA table_info(inbox_events)")
      .all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === "user_id")) return;

    const row = this.#database
      .query("SELECT COUNT(*) AS count FROM inbox_events")
      .get() as { count: number };
    if (row.count > 0) {
      this.#database.close();
      this.#closed = true;
      throw new Error("state_schema_upgrade_required:user_id");
    }
    this.#database.exec(
      "ALTER TABLE inbox_events ADD COLUMN user_id TEXT NOT NULL DEFAULT ''",
    );
  }

  accept(envelope: EventEnvelope): Admission {
    const now = new Date().toISOString();
    return this.#database.transaction(() => {
      const insert = this.#database
        .query(`
          INSERT OR IGNORE INTO inbox_events (
            event_id, connector_id, account_id, user_id, target_source_id, object_type, external_id,
            observed_at, payload_digest, state, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        `)
        .run(
          envelope.eventId,
          envelope.connectorId,
          envelope.accountId,
          envelope.userId,
          envelope.targetSourceId,
          envelope.objectType,
          envelope.externalId,
          envelope.observedAt,
          envelope.payloadDigest,
          now,
          now,
        );

      if (insert.changes === 1) return { status: "accepted" };

      const existing = this.#database
        .query("SELECT payload_digest FROM inbox_events WHERE event_id = ?")
        .get(envelope.eventId) as { payload_digest: string };
      return existing.payload_digest === envelope.payloadDigest
        ? { status: "duplicate" }
        : { status: "conflict" };
    })();
  }

  count(): number {
    const row = this.#database
      .query("SELECT COUNT(*) AS count FROM inbox_events")
      .get() as { count: number };
    return row.count;
  }

  nextDeliverable(): LedgerEvent | null {
    const row = this.#database
      .query(`
        SELECT * FROM inbox_events
        WHERE state IN ('pending', 'retryable_failed')
        ORDER BY created_at, event_id
        LIMIT 1
      `)
      .get() as EventRow | null;
    return row ? fromRow(row) : null;
  }

  claimNext(
    now = new Date(),
    staleAfterMilliseconds = 5 * 60 * 1000,
  ): LedgerEvent | null {
    const claimedAt = now.toISOString();
    const staleBefore = new Date(
      now.getTime() - staleAfterMilliseconds,
    ).toISOString();
    const claim = this.#database.transaction((): EventRow | null => {
      const candidate = this.#database
        .query(`
          SELECT * FROM inbox_events
          WHERE state IN ('pending', 'retryable_failed')
             OR (state = 'delivering' AND updated_at <= ?)
          ORDER BY created_at, event_id
          LIMIT 1
        `)
        .get(staleBefore) as EventRow | null;
      if (candidate === null) return null;

      const result = this.#database
        .query(`
          UPDATE inbox_events
          SET state = 'delivering', attempts = attempts + 1,
              failure_code = NULL, updated_at = ?
          WHERE event_id = ? AND state = ? AND updated_at = ?
        `)
        .run(
          claimedAt,
          candidate.event_id,
          candidate.state,
          candidate.updated_at,
        );
      if (result.changes !== 1) return null;
      return this.#database
        .query("SELECT * FROM inbox_events WHERE event_id = ?")
        .get(candidate.event_id) as EventRow;
    });

    const row = claim.immediate() as unknown as EventRow | null;
    return row ? fromRow(row) : null;
  }

  markRetryableFailure(
    eventId: string,
    attempt: number,
    failureCode: string,
  ): void {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(failureCode)) {
      throw new Error("failureCode must be a non-sensitive machine code");
    }
    const result = this.#database
      .query(`
        UPDATE inbox_events
        SET state = 'retryable_failed', failure_code = ?, updated_at = ?
        WHERE event_id = ? AND state = 'delivering' AND attempts = ?
      `)
      .run(failureCode, new Date().toISOString(), eventId, attempt);
    if (result.changes !== 1) throw new Error("invalid event state transition");
  }

  markCommitted(eventId: string, attempt: number): void {
    const result = this.#database
      .query(`
        UPDATE inbox_events
        SET state = 'committed', failure_code = NULL, updated_at = ?
        WHERE event_id = ? AND state = 'delivering' AND attempts = ?
      `)
      .run(new Date().toISOString(), eventId, attempt);
    if (result.changes !== 1) throw new Error("invalid event state transition");
  }

  close(): void {
    if (this.#closed) return;
    this.#database.close();
    this.#closed = true;
  }

  deleteDatabase(): void {
    this.close();
    if (this.#path === ":memory:") return;
    for (const suffix of ["", "-shm", "-wal"]) {
      rmSync(`${this.#path}${suffix}`, { force: true });
    }
  }
}

function fromRow(row: EventRow): LedgerEvent {
  return {
    eventId: row.event_id,
    connectorId: row.connector_id,
    accountId: row.account_id,
    userId: row.user_id,
    targetSourceId: row.target_source_id,
    objectType: row.object_type,
    externalId: row.external_id,
    observedAt: row.observed_at,
    payloadDigest: row.payload_digest,
    state: row.state,
    attempts: row.attempts,
    failureCode: row.failure_code,
  };
}
