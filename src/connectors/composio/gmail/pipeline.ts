import { createHash } from "node:crypto";
import type { CanonicalRecord } from "../../../core/canonical-record";
import type {
  Admission,
  SqliteEventLedger,
} from "../../../state/sqlite-event-ledger";
import { verifyComposioWebhook } from "../webhook";
import {
  type GmailContentMode,
  type GmailMessage,
  normalizeGmailMessage,
} from "./normalize";

export interface GmailHydrator {
  getMessage(
    userId: string,
    accountId: string,
    externalId: string,
  ): Promise<GmailMessage>;
}

export interface RecordSink {
  upsert(record: CanonicalRecord): Promise<unknown>;
}

type IngressConfiguration = {
  ledger: SqliteEventLedger;
  routes: ReadonlyMap<string, string>;
  secret: string;
};

export class ComposioGmailIngress {
  readonly #ledger: SqliteEventLedger;
  readonly #routes: ReadonlyMap<string, string>;
  readonly #secret: string;

  constructor({ ledger, routes, secret }: IngressConfiguration) {
    this.#ledger = ledger;
    this.#routes = routes;
    this.#secret = secret;
  }

  receive({
    headers,
    rawBody,
    now,
  }: {
    headers: Headers;
    rawBody: string;
    now?: Date;
  }): Admission {
    const payload = verifyComposioWebhook({
      headers,
      rawBody,
      secret: this.#secret,
      ...(now ? { now } : {}),
    });
    if (payload.metadata.trigger_slug !== "GMAIL_NEW_GMAIL_MESSAGE") {
      throw new Error("unsupported_trigger");
    }
    const externalId = payload.data.id;
    if (typeof externalId !== "string" || externalId.length === 0) {
      throw new Error("invalid_gmail_message");
    }
    const targetSourceId = this.#routes.get(
      payload.metadata.connected_account_id,
    );
    if (targetSourceId === undefined) {
      throw new Error("unknown_connected_account");
    }

    const observedAt = normalizeTimestamp(payload.timestamp);
    if (observedAt === null) throw new Error("invalid_event_timestamp");

    return this.#ledger.accept({
      eventId: payload.id,
      connectorId: "composio-gmail",
      accountId: payload.metadata.connected_account_id,
      userId: payload.metadata.user_id,
      targetSourceId,
      objectType: "gmail-message",
      externalId,
      observedAt,
      payloadDigest: createHash("sha256").update(rawBody).digest("hex"),
    });
  }
}

type WorkerConfiguration = {
  ledger: SqliteEventLedger;
  routes: ReadonlyMap<string, string>;
  hydrator: GmailHydrator;
  sinks: ReadonlyMap<string, RecordSink>;
  contentMode?: GmailContentMode;
};

export class GmailDeliveryWorker {
  readonly #ledger: SqliteEventLedger;
  readonly #routes: ReadonlyMap<string, string>;
  readonly #hydrator: GmailHydrator;
  readonly #sinks: ReadonlyMap<string, RecordSink>;
  readonly #contentMode: GmailContentMode;

  constructor({
    ledger,
    routes,
    hydrator,
    sinks,
    contentMode = "metadata",
  }: WorkerConfiguration) {
    this.#ledger = ledger;
    this.#routes = routes;
    this.#hydrator = hydrator;
    this.#sinks = sinks;
    this.#contentMode = contentMode;
  }

  async runOnce(): Promise<{
    status: "idle" | "committed" | "retryable_failed";
  }> {
    const event = this.#ledger.claimNext();
    if (event === null) return { status: "idle" };

    try {
      const configuredSourceId = this.#routes.get(event.accountId);
      if (configuredSourceId !== event.targetSourceId) {
        throw new Error("route_changed");
      }
      const sink = this.#sinks.get(event.targetSourceId);
      if (sink === undefined) throw new Error("sink_missing");
      const message = await this.#hydrator.getMessage(
        event.userId,
        event.accountId,
        event.externalId,
      );
      const record = normalizeGmailMessage({
        accountId: event.accountId,
        targetSourceId: event.targetSourceId,
        observedAt: event.observedAt,
        contentMode: this.#contentMode,
        message,
      });
      await sink.upsert(record);
      this.#ledger.markCommitted(event.eventId, event.attempts);
      return { status: "committed" };
    } catch {
      this.#ledger.markRetryableFailure(
        event.eventId,
        event.attempts,
        "delivery_failed",
      );
      return { status: "retryable_failed" };
    }
  }
}

function normalizeTimestamp(value: string): string | null {
  const milliseconds = Date.parse(value);
  return Number.isNaN(milliseconds)
    ? null
    : new Date(milliseconds).toISOString();
}
