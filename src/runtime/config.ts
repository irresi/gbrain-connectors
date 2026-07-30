import { isAbsolute, resolve, sep } from "node:path";
import type { GmailContentMode } from "../connectors/composio/gmail/normalize";

export type RuntimeConfig = {
  composioApiKey: string;
  webhookSecret: string;
  connectedAccountId: string;
  gbrainMcpUrl: string;
  gbrainApiToken: string;
  gbrainSourceId: string;
  statePath: string;
  contentMode: GmailContentMode;
  port: number;
  workerIntervalMs: number;
};

export function loadRuntimeConfig(
  environment: Record<string, string | undefined>,
  workingDirectory = process.cwd(),
): RuntimeConfig {
  const statePath = required(environment, "CONNECTOR_STATE_PATH");
  const checkoutRoot = `${resolve(workingDirectory)}${sep}`;
  if (
    !isAbsolute(statePath) ||
    statePath === ":memory:" ||
    resolve(statePath).startsWith(checkoutRoot)
  ) {
    throw new Error("invalid_CONNECTOR_STATE_PATH");
  }
  const contentMode = environment.CONTENT_MODE ?? "metadata";
  if (contentMode !== "metadata" && contentMode !== "body") {
    throw new Error("invalid_CONTENT_MODE");
  }

  return {
    composioApiKey: required(environment, "COMPOSIO_API_KEY"),
    webhookSecret: required(environment, "COMPOSIO_WEBHOOK_SECRET"),
    connectedAccountId: required(environment, "COMPOSIO_CONNECTED_ACCOUNT_ID"),
    gbrainMcpUrl: required(environment, "GBRAIN_MCP_URL"),
    gbrainApiToken: required(environment, "GBRAIN_API_TOKEN"),
    gbrainSourceId: required(environment, "GBRAIN_SOURCE_ID"),
    statePath,
    contentMode,
    port: positiveInteger(environment.PORT, 3000, "PORT"),
    workerIntervalMs: positiveInteger(
      environment.WORKER_INTERVAL_MS,
      1000,
      "WORKER_INTERVAL_MS",
    ),
  };
}

function required(
  environment: Record<string, string | undefined>,
  name: string,
): string {
  const value = environment[name];
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`missing_${name}`);
  }
  return value;
}

function positiveInteger(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    throw new Error(`invalid_${name}`);
  }
  return parsed;
}
