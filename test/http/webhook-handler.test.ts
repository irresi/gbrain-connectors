import { describe, expect, test } from "bun:test";
import {
  ComposioWebhookError,
  type ComposioWebhookErrorCode,
} from "../../src/connectors/composio/webhook";
import { createWebhookHandler } from "../../src/http/webhook-handler";

const secret = "never-return-this-secret";

function request(body = "{}") {
  return new Request("http://localhost/webhooks/composio", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

describe("webhook HTTP handler", () => {
  test("acknowledges durable admission before asynchronous delivery", async () => {
    const handler = createWebhookHandler({
      receive: () => ({ status: "accepted" }),
    });

    const response = await handler(request());

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "accepted" });
  });

  test("acknowledges replayed events without re-enqueuing", async () => {
    const handler = createWebhookHandler({
      receive: () => ({ status: "duplicate" }),
    });

    const response = await handler(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "duplicate" });
  });

  test("returns a generic authentication error without reflecting secrets or payloads", async () => {
    const handler = createWebhookHandler({
      receive: () => {
        throw new ComposioWebhookError("invalid_signature");
      },
    });

    const response = await handler(request("private email body"));
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).toBe('{"error":"invalid_webhook"}');
    expect(body).not.toContain(secret);
    expect(body).not.toContain("private email body");
  });

  test("classifies every Composio authentication and replay error as unauthorized", async () => {
    const codes: ComposioWebhookErrorCode[] = [
      "missing_secret",
      "missing_headers",
      "invalid_timestamp",
      "stale_timestamp",
      "invalid_signature",
    ];

    for (const code of codes) {
      const handler = createWebhookHandler({
        receive: () => {
          throw new ComposioWebhookError(code);
        },
      });
      const response = await handler(request());
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "invalid_webhook" });
    }
  });

  test("classifies a signed but malformed payload as a bad request", async () => {
    const handler = createWebhookHandler({
      receive: () => {
        throw new ComposioWebhookError("invalid_payload");
      },
    });

    const response = await handler(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "rejected_webhook" });
  });

  test("rejects oversized bodies before admission", async () => {
    let called = false;
    const handler = createWebhookHandler(
      {
        receive: () => {
          called = true;
          return { status: "accepted" };
        },
      },
      { maximumBodyBytes: 8 },
    );

    const response = await handler(request("0123456789"));

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large" });
    expect(called).toBeFalse();
  });

  test("rejects invalid UTF-8 before admission", async () => {
    let receiveCalls = 0;
    const handler = createWebhookHandler({
      receive() {
        receiveCalls += 1;
        return { status: "accepted" };
      },
    });
    const response = await handler(
      new Request("http://localhost/webhooks/composio", {
        method: "POST",
        body: new Uint8Array([0xff]),
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
    expect(receiveCalls).toBe(0);
  });
});
