import { createHmac, timingSafeEqual } from "node:crypto";

export type ComposioV3Metadata = {
  log_id: string;
  trigger_slug: string;
  trigger_id: string;
  connected_account_id: string;
  auth_config_id: string;
  user_id: string;
};

export type ComposioV3Webhook = {
  id: string;
  type: "composio.trigger.message";
  metadata: ComposioV3Metadata;
  data: Record<string, unknown>;
  timestamp: string;
};

export type ComposioWebhookErrorCode =
  | "missing_secret"
  | "missing_headers"
  | "invalid_timestamp"
  | "stale_timestamp"
  | "invalid_signature"
  | "invalid_payload";

export class ComposioWebhookError extends Error {
  readonly code: ComposioWebhookErrorCode;

  constructor(code: ComposioWebhookErrorCode) {
    super(code);
    this.name = "ComposioWebhookError";
    this.code = code;
  }
}

type VerifyInput = {
  headers: Headers;
  rawBody: string;
  secret: string;
  now?: Date;
  toleranceSeconds?: number;
};

export function verifyComposioWebhook({
  headers,
  rawBody,
  secret,
  now = new Date(),
  toleranceSeconds = 300,
}: VerifyInput): ComposioV3Webhook {
  if (secret.length === 0) throw new ComposioWebhookError("missing_secret");

  const webhookId = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signature = headers.get("webhook-signature");
  if (!webhookId || !timestamp || !signature) {
    throw new ComposioWebhookError("missing_headers");
  }

  const timestampSeconds = Number(timestamp);
  if (!Number.isInteger(timestampSeconds)) {
    throw new ComposioWebhookError("invalid_timestamp");
  }
  const ageSeconds = Math.abs(now.getTime() / 1000 - timestampSeconds);
  if (toleranceSeconds > 0 && ageSeconds > toleranceSeconds) {
    throw new ComposioWebhookError("stale_timestamp");
  }

  const expected = createHmac("sha256", secret)
    .update(`${webhookId}.${timestamp}.${rawBody}`)
    .digest("base64");
  const received = signature.includes(",")
    ? signature.slice(signature.indexOf(",") + 1)
    : signature;
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  if (
    expectedBytes.length !== receivedBytes.length ||
    !timingSafeEqual(expectedBytes, receivedBytes)
  ) {
    throw new ComposioWebhookError("invalid_signature");
  }

  let candidate: unknown;
  try {
    candidate = JSON.parse(rawBody);
  } catch {
    throw new ComposioWebhookError("invalid_payload");
  }
  if (!isV3Webhook(candidate)) {
    throw new ComposioWebhookError("invalid_payload");
  }
  return candidate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasStrings(
  value: Record<string, unknown>,
  fields: readonly string[],
): boolean {
  return fields.every(
    (field) => typeof value[field] === "string" && value[field].length > 0,
  );
}

function isV3Webhook(value: unknown): value is ComposioV3Webhook {
  if (!isRecord(value) || !isRecord(value.metadata) || !isRecord(value.data)) {
    return false;
  }
  if (
    !hasStrings(value, ["id", "type", "timestamp"]) ||
    value.type !== "composio.trigger.message"
  ) {
    return false;
  }
  return hasStrings(value.metadata, [
    "log_id",
    "trigger_slug",
    "trigger_id",
    "connected_account_id",
    "auth_config_id",
    "user_id",
  ]);
}
