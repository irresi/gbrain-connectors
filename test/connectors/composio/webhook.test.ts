import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  ComposioWebhookError,
  verifyComposioWebhook,
} from "../../../src/connectors/composio/webhook";

const secret = "synthetic-webhook-secret";
const webhookId = "whmsg_test_1";
const timestamp = "1785412800";
const rawBody = JSON.stringify({
  id: "msg_synthetic_1",
  type: "composio.trigger.message",
  metadata: {
    log_id: "log_synthetic_1",
    trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
    trigger_id: "trigger_synthetic_1",
    connected_account_id: "ca_synthetic_1",
    auth_config_id: "ac_synthetic_1",
    user_id: "user_synthetic_1",
  },
  data: { message_id: "gmail_synthetic_1" },
  timestamp: "2026-07-30T12:00:00Z",
});

function signature(body = rawBody): string {
  const digest = createHmac("sha256", secret)
    .update(`${webhookId}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${digest}`;
}

function headers(body = rawBody): Headers {
  return new Headers({
    "webhook-id": webhookId,
    "webhook-timestamp": timestamp,
    "webhook-signature": signature(body),
  });
}

describe("Composio webhook verification", () => {
  test("verifies the raw request and returns a V3 envelope", () => {
    const payload = verifyComposioWebhook({
      headers: headers(),
      rawBody,
      secret,
      now: new Date("2026-07-30T12:00:30Z"),
    });

    expect(payload.id).toBe("msg_synthetic_1");
    expect(payload.metadata.connected_account_id).toBe("ca_synthetic_1");
    expect(payload.data).toEqual({ message_id: "gmail_synthetic_1" });
  });

  test("rejects a body changed after signing", () => {
    const changedBody = rawBody.replace(
      "gmail_synthetic_1",
      "gmail_attacker_1",
    );

    expect(() =>
      verifyComposioWebhook({
        headers: headers(),
        rawBody: changedBody,
        secret,
        now: new Date("2026-07-30T12:00:30Z"),
      }),
    ).toThrow(new ComposioWebhookError("invalid_signature"));
  });

  test("rejects a valid but stale request outside the replay window", () => {
    expect(() =>
      verifyComposioWebhook({
        headers: headers(),
        rawBody,
        secret,
        now: new Date("2026-07-30T12:06:00Z"),
      }),
    ).toThrow(new ComposioWebhookError("stale_timestamp"));
  });

  test("rejects malformed V3 payloads before routing", () => {
    const malformed = JSON.stringify({ id: "msg_synthetic_1", data: {} });

    expect(() =>
      verifyComposioWebhook({
        headers: headers(malformed),
        rawBody: malformed,
        secret,
        now: new Date("2026-07-30T12:00:30Z"),
      }),
    ).toThrow(new ComposioWebhookError("invalid_payload"));
  });
});
