import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  ComposioGmailIngress,
  GmailDeliveryWorker,
  type GmailHydrator,
  type RecordSink,
} from "../../../src/connectors/composio/gmail/pipeline";
import type { CanonicalRecord } from "../../../src/core/canonical-record";
import { SqliteEventLedger } from "../../../src/state/sqlite-event-ledger";

const secret = "synthetic-webhook-secret";
const timestamp = "1785412800";
const webhookId = "whmsg-synthetic-1";
const payload = {
  id: "msg-synthetic-1",
  type: "composio.trigger.message",
  metadata: {
    log_id: "log-synthetic-1",
    trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
    trigger_id: "trigger-synthetic-1",
    connected_account_id: "ca-synthetic-1",
    auth_config_id: "ac-synthetic-1",
    user_id: "user-synthetic-1",
  },
  data: {
    id: "gmail-message-1",
    message_id: "rfc-message-id-1",
    thread_id: "thread-1",
    subject: "Synthetic interview invitation",
    sender: "Recruiter Example <recruiter@example.test>",
    to: "Candidate Example <candidate@example.test>",
    message_timestamp: "2026-07-30T11:59:00Z",
    message_text: "Synthetic fixture body",
    label_ids: ["INBOX"],
  },
  timestamp: "2026-07-30T12:00:00Z",
};
const rawBody = JSON.stringify(payload);

function signedHeaders(): Headers {
  const signature = createHmac("sha256", secret)
    .update(`${webhookId}.${timestamp}.${rawBody}`)
    .digest("base64");
  return new Headers({
    "webhook-id": webhookId,
    "webhook-timestamp": timestamp,
    "webhook-signature": `v1,${signature}`,
  });
}

class SyntheticHydrator implements GmailHydrator {
  calls = 0;
  inputs: Array<{ userId: string; accountId: string; externalId: string }> = [];
  async getMessage(
    userId: string,
    accountId: string,
    externalId: string,
  ): Promise<typeof payload.data> {
    this.calls += 1;
    this.inputs.push({ userId, accountId, externalId });
    return payload.data;
  }
}

class RecordingSink implements RecordSink {
  records: CanonicalRecord[] = [];
  failuresRemaining = 0;

  async upsert(record: CanonicalRecord): Promise<void> {
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error("synthetic private provider failure");
    }
    this.records.push(record);
  }
}

const ledgers: SqliteEventLedger[] = [];
afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
});

function ledger(): SqliteEventLedger {
  const instance = new SqliteEventLedger(":memory:");
  ledgers.push(instance);
  return instance;
}

describe("Composio Gmail to GBrain vertical slice", () => {
  test("admits, hydrates, normalizes, and commits one source-scoped record", async () => {
    const eventLedger = ledger();
    const routes = new Map([["ca-synthetic-1", "career-email"]]);
    const ingress = new ComposioGmailIngress({
      ledger: eventLedger,
      routes,
      secret,
    });
    const hydrator = new SyntheticHydrator();
    const sink = new RecordingSink();
    const worker = new GmailDeliveryWorker({
      ledger: eventLedger,
      routes,
      hydrator,
      sinks: new Map([["career-email", sink]]),
    });

    expect(
      ingress.receive({
        headers: signedHeaders(),
        rawBody,
        now: new Date("2026-07-30T12:00:30Z"),
      }),
    ).toEqual({ status: "accepted" });
    expect(eventLedger.nextDeliverable()).toMatchObject({
      userId: "user-synthetic-1",
      accountId: "ca-synthetic-1",
    });
    expect(await worker.runOnce()).toEqual({ status: "committed" });
    expect(hydrator.inputs).toEqual([
      {
        userId: "user-synthetic-1",
        accountId: "ca-synthetic-1",
        externalId: "gmail-message-1",
      },
    ]);
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({
      externalId: "gmail-message-1",
      targetSourceId: "career-email",
    });
    expect(eventLedger.nextDeliverable()).toBeNull();

    expect(
      ingress.receive({
        headers: signedHeaders(),
        rawBody,
        now: new Date("2026-07-30T12:00:30Z"),
      }),
    ).toEqual({ status: "duplicate" });
    expect(await worker.runOnce()).toEqual({ status: "idle" });
    expect(sink.records).toHaveLength(1);
  });

  test("fails closed when no source route exists", () => {
    const ingress = new ComposioGmailIngress({
      ledger: ledger(),
      routes: new Map(),
      secret,
    });

    expect(() =>
      ingress.receive({
        headers: signedHeaders(),
        rawBody,
        now: new Date("2026-07-30T12:00:30Z"),
      }),
    ).toThrow("unknown_connected_account");
  });

  test("does not reroute an admitted event after configuration changes", async () => {
    const eventLedger = ledger();
    const routes = new Map([["ca-synthetic-1", "career-email"]]);
    const ingress = new ComposioGmailIngress({
      ledger: eventLedger,
      routes,
      secret,
    });
    const originalSink = new RecordingSink();
    const changedSink = new RecordingSink();
    const worker = new GmailDeliveryWorker({
      ledger: eventLedger,
      routes,
      hydrator: new SyntheticHydrator(),
      sinks: new Map([
        ["career-email", originalSink],
        ["other-source", changedSink],
      ]),
    });
    ingress.receive({
      headers: signedHeaders(),
      rawBody,
      now: new Date("2026-07-30T12:00:30Z"),
    });

    routes.set("ca-synthetic-1", "other-source");

    expect(await worker.runOnce()).toEqual({ status: "retryable_failed" });
    expect(originalSink.records).toHaveLength(0);
    expect(changedSink.records).toHaveLength(0);
  });

  test("retries a failed GBrain delivery without storing the private error", async () => {
    const eventLedger = ledger();
    const routes = new Map([["ca-synthetic-1", "career-email"]]);
    const ingress = new ComposioGmailIngress({
      ledger: eventLedger,
      routes,
      secret,
    });
    const sink = new RecordingSink();
    sink.failuresRemaining = 1;
    const worker = new GmailDeliveryWorker({
      ledger: eventLedger,
      routes,
      hydrator: new SyntheticHydrator(),
      sinks: new Map([["career-email", sink]]),
    });
    ingress.receive({
      headers: signedHeaders(),
      rawBody,
      now: new Date("2026-07-30T12:00:30Z"),
    });

    expect(await worker.runOnce()).toEqual({ status: "retryable_failed" });
    expect(eventLedger.nextDeliverable()).toMatchObject({
      attempts: 1,
      failureCode: "delivery_failed",
    });
    expect(await worker.runOnce()).toEqual({ status: "committed" });
    expect(sink.records).toHaveLength(1);
  });
});
