import { ComposioWebhookError } from "../connectors/composio/webhook";
import type { Admission } from "../state/sqlite-event-ledger";

export interface WebhookReceiver {
  receive(input: { headers: Headers; rawBody: string }): Admission;
}

export function createWebhookHandler(
  receiver: WebhookReceiver,
  { maximumBodyBytes = 1_048_576 }: { maximumBodyBytes?: number } = {},
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== "/webhooks/composio"
    ) {
      return json({ error: "not_found" }, 404);
    }

    const body = await readLimitedBody(request, maximumBodyBytes);
    if (body.status === "too_large") {
      return json({ error: "payload_too_large" }, 413);
    }
    if (body.status === "invalid") {
      return json({ error: "invalid_body" }, 400);
    }
    const rawBody = body.value;

    try {
      const admission = receiver.receive({ headers: request.headers, rawBody });
      if (admission.status === "accepted") {
        return json({ status: "accepted" }, 202);
      }
      if (admission.status === "duplicate") {
        return json({ status: "duplicate" }, 200);
      }
      return json({ error: "event_conflict" }, 409);
    } catch (error) {
      if (isAuthenticationFailure(error)) {
        return json({ error: "invalid_webhook" }, 401);
      }
      return json({ error: "rejected_webhook" }, 400);
    }
  };
}

async function readLimitedBody(
  request: Request,
  maximumBodyBytes: number,
): Promise<
  | { status: "ok"; value: string }
  | { status: "too_large" }
  | { status: "invalid" }
> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBodyBytes) {
    return { status: "too_large" };
  }
  if (request.body === null) return { status: "ok", value: "" };

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytesRead = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > maximumBodyBytes) {
        await reader.cancel();
        return { status: "too_large" };
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return { status: "ok", value: body };
  } catch {
    return { status: "invalid" };
  } finally {
    reader.releaseLock();
  }
}

function isAuthenticationFailure(error: unknown): boolean {
  if (!(error instanceof ComposioWebhookError)) return false;
  return [
    "missing_secret",
    "missing_headers",
    "stale_timestamp",
    "invalid_signature",
    "invalid_timestamp",
  ].includes(error.code);
}

function json(body: Record<string, string>, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}
