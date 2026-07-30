import { Composio } from "@composio/core";
import type { GmailMessage } from "./normalize";
import type { GmailHydrator } from "./pipeline";

const GMAIL_TOOL = "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID";
// Composio's authenticated tools API reports this as Gmail's published version;
// the same version passed the bounded read-only live canary documented in README.
const GMAIL_TOOL_VERSION = "00000000_00";

export interface ComposioToolExecutor {
  execute(slug: string, input: Record<string, unknown>): Promise<unknown>;
}

export class ComposioGmailHydrator implements GmailHydrator {
  readonly #executor: ComposioToolExecutor;

  constructor(executor: ComposioToolExecutor) {
    this.#executor = executor;
  }

  async getMessage(
    userId: string,
    connectedAccountId: string,
    externalId: string,
  ): Promise<GmailMessage> {
    const result = await this.#executor.execute(GMAIL_TOOL, {
      userId,
      connectedAccountId,
      version: GMAIL_TOOL_VERSION,
      arguments: { message_id: externalId, format: "full" },
    });
    if (
      !isObject(result) ||
      result.successful !== true ||
      !isObject(result.data)
    ) {
      throw new Error("composio_gmail_hydration_failed");
    }

    const timestamp = stringField(
      result.data,
      "messageTimestamp",
      "message_timestamp",
    );
    if (timestamp === undefined) {
      throw new Error("composio_gmail_hydration_failed");
    }

    return {
      id: externalId,
      message_timestamp: timestamp,
      ...(optionalString(result.data, "messageId", "message_id") !== undefined
        ? {
            message_id: optionalString(result.data, "messageId", "message_id"),
          }
        : {}),
      ...(optionalString(result.data, "threadId", "thread_id") !== undefined
        ? { thread_id: optionalString(result.data, "threadId", "thread_id") }
        : {}),
      ...(optionalString(result.data, "subject") !== undefined
        ? { subject: optionalString(result.data, "subject") }
        : {}),
      ...(optionalString(result.data, "sender") !== undefined
        ? { sender: optionalString(result.data, "sender") }
        : {}),
      ...(optionalString(result.data, "to") !== undefined
        ? { to: optionalString(result.data, "to") }
        : {}),
      ...(optionalString(result.data, "messageText", "message_text") !==
      undefined
        ? {
            message_text: optionalString(
              result.data,
              "messageText",
              "message_text",
            ),
          }
        : {}),
      label_ids: stringArray(result.data.labelIds ?? result.data.label_ids),
    };
  }
}

export function createComposioToolExecutor(
  apiKey: string,
): ComposioToolExecutor {
  if (apiKey.length === 0) throw new Error("missing_composio_api_key");
  const composio = new Composio({
    apiKey,
    allowTracking: false,
    toolkitVersions: { gmail: GMAIL_TOOL_VERSION },
  });
  return {
    async execute(slug, input) {
      type ExecuteInput = Parameters<typeof composio.tools.execute>[1];
      return composio.tools.execute(slug, input as ExecuteInput);
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringField(
  object: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = object[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function optionalString(
  object: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  return stringField(object, ...keys);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}
