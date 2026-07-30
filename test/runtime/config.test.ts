import { describe, expect, test } from "bun:test";
import { loadRuntimeConfig } from "../../src/runtime/config";

const complete = {
  COMPOSIO_API_KEY: "synthetic-api-key",
  COMPOSIO_WEBHOOK_SECRET: "synthetic-webhook-secret",
  COMPOSIO_CONNECTED_ACCOUNT_ID: "ca-synthetic",
  GBRAIN_MCP_URL: "https://brain.example.test/mcp",
  GBRAIN_API_TOKEN: "synthetic-gbrain-token",
  GBRAIN_SOURCE_ID: "career-email",
  CONNECTOR_STATE_PATH: "/tmp/gbrain-connectors.synthetic.db",
};

describe("runtime configuration", () => {
  test("defaults to metadata-only retention", () => {
    expect(loadRuntimeConfig(complete)).toMatchObject({
      contentMode: "metadata",
      port: 3000,
      workerIntervalMs: 1000,
      statePath: "/tmp/gbrain-connectors.synthetic.db",
    });
  });

  test("requires an absolute state path outside the repository", () => {
    expect(() =>
      loadRuntimeConfig({ ...complete, CONNECTOR_STATE_PATH: "state.db" }),
    ).toThrow("invalid_CONNECTOR_STATE_PATH");
    expect(() =>
      loadRuntimeConfig(
        {
          ...complete,
          CONNECTOR_STATE_PATH: "/workspace/gbrain-connectors/state.db",
        },
        "/workspace/gbrain-connectors",
      ),
    ).toThrow("invalid_CONNECTOR_STATE_PATH");
  });

  test("names a missing variable without including any configured values", () => {
    expect(() =>
      loadRuntimeConfig({ ...complete, COMPOSIO_WEBHOOK_SECRET: "" }),
    ).toThrow("missing_COMPOSIO_WEBHOOK_SECRET");
  });
});
