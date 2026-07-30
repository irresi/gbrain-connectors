import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync, statSync } from "node:fs";
import { SqliteEventLedger } from "../../src/state/sqlite-event-ledger";

const ledgers: SqliteEventLedger[] = [];

afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
});

function createLedger(): SqliteEventLedger {
  const ledger = new SqliteEventLedger(":memory:");
  ledgers.push(ledger);
  return ledger;
}

function createLegacyLedger(path: string, withPendingRow: boolean): void {
  const database = new Database(path, { create: true });
  database.exec(`
    CREATE TABLE inbox_events (
      event_id TEXT PRIMARY KEY,
      connector_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      target_source_id TEXT NOT NULL,
      object_type TEXT NOT NULL,
      external_id TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      failure_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  if (withPendingRow) {
    database
      .query(`
        INSERT INTO inbox_events VALUES (
          'legacy-event', 'composio-gmail', 'legacy-account', 'career-email',
          'gmail-message', 'legacy-message', '2026-07-30T12:00:00.000Z',
          'legacy-digest', 'pending', 0, NULL,
          '2026-07-30T12:00:00.000Z', '2026-07-30T12:00:00.000Z'
        )
      `)
      .run();
  }
  database.close();
}

const envelope = {
  eventId: "evt-1",
  connectorId: "composio-gmail",
  accountId: "account-a",
  userId: "user-a",
  targetSourceId: "career-email",
  objectType: "gmail-message",
  externalId: "message-1",
  observedAt: "2026-07-30T12:00:00.000Z",
  payloadDigest: "a".repeat(64),
};

describe("SQLite event ledger", () => {
  test("admits an event once and reports an exact replay as duplicate", () => {
    const ledger = createLedger();

    expect(ledger.accept(envelope)).toEqual({ status: "accepted" });
    expect(ledger.accept(envelope)).toEqual({ status: "duplicate" });
    expect(ledger.count()).toBe(1);
  });

  test("rejects an event id replayed with different content", () => {
    const ledger = createLedger();
    ledger.accept(envelope);

    expect(
      ledger.accept({ ...envelope, payloadDigest: "b".repeat(64) }),
    ).toEqual({ status: "conflict" });
    expect(ledger.count()).toBe(1);
  });

  test("persists only routing metadata, not a raw provider payload", () => {
    const ledger = createLedger();
    ledger.accept(envelope);

    const event = ledger.nextDeliverable();
    expect(event).toMatchObject(envelope);
    expect(event).not.toHaveProperty("payload");
    expect(event).not.toHaveProperty("rawBody");
  });

  test("upgrades an empty pre-user-id database before admission", () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/gbrain-connectors-empty-legacy-${crypto.randomUUID()}.db`;
    createLegacyLedger(path, false);
    const ledger = new SqliteEventLedger(path);
    ledgers.push(ledger);

    expect(ledger.accept(envelope)).toEqual({ status: "accepted" });
    expect(ledger.nextDeliverable()).toMatchObject({ userId: "user-a" });

    ledger.deleteDatabase();
  });

  test("fails closed when legacy queued events lack a Composio user id", () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/gbrain-connectors-populated-legacy-${crypto.randomUUID()}.db`;
    createLegacyLedger(path, true);

    expect(() => new SqliteEventLedger(path)).toThrow(
      "state_schema_upgrade_required:user_id",
    );
    rmSync(path, { force: true });
  });

  test("makes retryable failures deliverable after a process restart", () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/gbrain-connectors-ledger-${crypto.randomUUID()}.db`;
    const first = new SqliteEventLedger(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    first.accept(envelope);
    const claim = first.claimNext();
    first.markRetryableFailure(
      envelope.eventId,
      claim?.attempts ?? -1,
      "provider_unavailable",
    );
    first.close();

    const reopened = new SqliteEventLedger(path);
    ledgers.push(reopened);
    expect(reopened.nextDeliverable()).toMatchObject({
      eventId: envelope.eventId,
      state: "retryable_failed",
      attempts: 1,
    });
    reopened.deleteDatabase();
  });

  test("recovers an event interrupted after it was claimed", () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/gbrain-connectors-interrupted-${crypto.randomUUID()}.db`;
    const first = new SqliteEventLedger(path);
    first.accept(envelope);
    first.claimNext();
    first.close();

    const reopened = new SqliteEventLedger(path);
    ledgers.push(reopened);
    expect(reopened.nextDeliverable()).toBeNull();
    expect(
      reopened.claimNext(new Date(Date.now() + 6 * 60 * 1000)),
    ).toMatchObject({
      eventId: envelope.eventId,
      state: "delivering",
      attempts: 2,
      failureCode: null,
    });
    reopened.deleteDatabase();
  });

  test("atomically claims an event once across competing ledger instances", () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/gbrain-connectors-claim-${crypto.randomUUID()}.db`;
    const first = new SqliteEventLedger(path);
    const second = new SqliteEventLedger(path);
    ledgers.push(first, second);
    first.accept(envelope);

    expect(first.claimNext()).toMatchObject({ eventId: envelope.eventId });
    expect(second.claimNext()).toBeNull();

    second.close();
    first.deleteDatabase();
  });

  test("fences a stale worker after another worker reclaims its lease", () => {
    const ledger = createLedger();
    const startedAt = new Date("2026-07-30T12:00:00.000Z");
    ledger.accept(envelope);
    const staleClaim = ledger.claimNext(startedAt);
    const currentClaim = ledger.claimNext(
      new Date(startedAt.getTime() + 6 * 60 * 1000),
    );

    expect(() =>
      ledger.markCommitted(envelope.eventId, staleClaim?.attempts ?? -1),
    ).toThrow("invalid event state transition");
    ledger.markCommitted(envelope.eventId, currentClaim?.attempts ?? -1);
    expect(ledger.nextDeliverable()).toBeNull();
  });

  test("does not redeliver a committed event", () => {
    const ledger = createLedger();
    ledger.accept(envelope);
    const claim = ledger.claimNext();
    ledger.markCommitted(envelope.eventId, claim?.attempts ?? -1);

    expect(ledger.nextDeliverable()).toBeNull();
  });

  test("rejects free-form failure text that could leak provider data", () => {
    const ledger = createLedger();
    ledger.accept(envelope);
    const claim = ledger.claimNext();

    expect(() =>
      ledger.markRetryableFailure(
        envelope.eventId,
        claim?.attempts ?? -1,
        "failed while processing alice@example.test",
      ),
    ).toThrow("failureCode must be a non-sensitive machine code");
  });
});
