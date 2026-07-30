import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GmailMessage } from "../../src/connectors/composio/gmail/normalize";
import {
  ComposioGmailIngress,
  GmailDeliveryWorker,
  type GmailHydrator,
  type RecordSink,
} from "../../src/connectors/composio/gmail/pipeline";
import type { CanonicalRecord } from "../../src/core/canonical-record";
import { deterministicSlug } from "../../src/core/canonical-record";
import { createWebhookHandler } from "../../src/http/webhook-handler";
import { SqliteEventLedger } from "../../src/state/sqlite-event-ledger";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

class SyntheticHydrator implements GmailHydrator {
  async getMessage(
    _accountId: string,
    externalId: string,
  ): Promise<GmailMessage> {
    return {
      id: externalId,
      message_id: "rfc-synthetic-1",
      thread_id: "thread-synthetic-1",
      subject: "Synthetic interview invitation",
      sender: "Recruiter Example <recruiter@example.test>",
      to: "Candidate Example <candidate@example.test>",
      message_timestamp: "2026-07-30T11:59:00Z",
      message_text: "PRIVATE_SYNTHETIC_BODY_MUST_NOT_REACH_STATE",
      label_ids: ["INBOX"],
    };
  }
}

class SearchableSyntheticGbrain implements RecordSink {
  readonly sourceId: string;
  readonly pages = new Map<string, CanonicalRecord>();

  constructor(sourceId: string) {
    this.sourceId = sourceId;
  }

  async upsert(record: CanonicalRecord): Promise<void> {
    if (record.targetSourceId !== this.sourceId) {
      throw new Error("source_route_mismatch");
    }
    this.pages.set(deterministicSlug(record), record);
  }

  search(query: string): CanonicalRecord[] {
    const needle = query.toLowerCase();
    return [...this.pages.values()].filter((record) =>
      `${record.title}\n${record.markdown}`.toLowerCase().includes(needle),
    );
  }
}

describe("synthetic Gmail webhook E2E", () => {
  test("survives restart, commits once, and remains searchable without raw inbox data", async () => {
    const directory = mkdtempSync(join(tmpdir(), "gbrain-connectors-e2e-"));
    directories.push(directory);
    const statePath = join(directory, "connector.db");
    const secret = "synthetic-webhook-secret";
    const webhookId = "whmsg-synthetic-e2e";
    const webhookTimestamp = "1785412800";
    const payload = {
      id: "event-synthetic-e2e",
      type: "composio.trigger.message",
      metadata: {
        log_id: "log-synthetic-e2e",
        trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
        trigger_id: "trigger-synthetic-e2e",
        connected_account_id: "ca-synthetic-e2e",
        auth_config_id: "ac-synthetic-e2e",
        user_id: "user-synthetic-e2e",
      },
      data: {
        id: "gmail-message-synthetic-e2e",
        message_text: "PRIVATE_SYNTHETIC_BODY_MUST_NOT_REACH_STATE",
      },
      timestamp: "2026-07-30T12:00:00Z",
    };
    const rawBody = JSON.stringify(payload);
    const signature = createHmac("sha256", secret)
      .update(`${webhookId}.${webhookTimestamp}.${rawBody}`)
      .digest("base64");
    const request = () =>
      new Request("http://localhost/webhooks/composio", {
        method: "POST",
        headers: {
          "webhook-id": webhookId,
          "webhook-timestamp": webhookTimestamp,
          "webhook-signature": `v1,${signature}`,
        },
        body: rawBody,
      });
    const routes = new Map([["ca-synthetic-e2e", "career-email"]]);

    const firstLedger = new SqliteEventLedger(statePath);
    const firstIngress = new ComposioGmailIngress({
      ledger: firstLedger,
      routes,
      secret,
    });
    const firstHandler = createWebhookHandler({
      receive: (input) =>
        firstIngress.receive({
          ...input,
          now: new Date("2026-07-30T12:00:30Z"),
        }),
    });
    const admitted = await firstHandler(request());
    expect(admitted.status).toBe(202);
    firstLedger.close();

    const restartedLedger = new SqliteEventLedger(statePath);
    const gbrain = new SearchableSyntheticGbrain("career-email");
    const worker = new GmailDeliveryWorker({
      ledger: restartedLedger,
      routes,
      hydrator: new SyntheticHydrator(),
      sinks: new Map([["career-email", gbrain]]),
    });
    expect(await worker.runOnce()).toEqual({ status: "committed" });
    expect(gbrain.pages.size).toBe(1);
    expect(gbrain.search("interview invitation")).toHaveLength(1);

    const replayIngress = new ComposioGmailIngress({
      ledger: restartedLedger,
      routes,
      secret,
    });
    const replayHandler = createWebhookHandler({
      receive: (input) =>
        replayIngress.receive({
          ...input,
          now: new Date("2026-07-30T12:00:30Z"),
        }),
    });
    expect((await replayHandler(request())).status).toBe(200);
    expect(await worker.runOnce()).toEqual({ status: "idle" });
    expect(gbrain.pages.size).toBe(1);
    restartedLedger.close();

    const databaseBytes = new Uint8Array(
      await Bun.file(statePath).arrayBuffer(),
    );
    const databaseText = new TextDecoder().decode(databaseBytes);
    expect(databaseText).not.toContain(
      "PRIVATE_SYNTHETIC_BODY_MUST_NOT_REACH_STATE",
    );
  });
});
