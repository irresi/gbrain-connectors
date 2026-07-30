import { describe, expect, test } from "bun:test";
import { createCanonicalRecord } from "../../src/core/canonical-record";
import {
  McpGbrainSink,
  type McpToolClient,
} from "../../src/gbrain/mcp-gbrain-sink";

class RecordingClient implements McpToolClient {
  calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  result: unknown = {
    content: [{ type: "text", text: '{"status":"created_or_updated"}' }],
  };

  async callTool(
    name: string,
    arguments_: Record<string, unknown>,
  ): Promise<unknown> {
    this.calls.push({ name, arguments: arguments_ });
    return this.result;
  }
}

function record(source = "career-email") {
  return createCanonicalRecord({
    connector: "composio",
    accountId: "account-a",
    objectType: "gmail-message",
    externalId: "message-1",
    observedAt: "2026-07-30T12:00:00.000Z",
    updatedAt: "2026-07-30T11:59:00.000Z",
    targetSourceId: source,
    title: "Synthetic message",
    markdown: "---\ntitle: Synthetic message\n---\n# Synthetic message\n",
    metadata: {},
  });
}

describe("MCP GBrain sink", () => {
  test("upserts a deterministic slug through put_page", async () => {
    const client = new RecordingClient();
    const sink = new McpGbrainSink({ client, sourceId: "career-email" });

    const receipt = await sink.upsert(record());

    expect(receipt).toEqual({
      status: "committed",
      slug: "connectors/composio/account-a/gmail-message/message-1",
    });
    expect(client.calls).toEqual([
      {
        name: "put_page",
        arguments: {
          slug: "connectors/composio/account-a/gmail-message/message-1",
          content: "---\ntitle: Synthetic message\n---\n# Synthetic message\n",
        },
      },
    ]);
  });

  test("fails closed before calling GBrain when the route targets another source", async () => {
    const client = new RecordingClient();
    const sink = new McpGbrainSink({ client, sourceId: "career-email" });

    await expect(sink.upsert(record("personal-email"))).rejects.toThrow(
      "source_route_mismatch",
    );
    expect(client.calls).toHaveLength(0);
  });

  test("returns a non-sensitive machine error when GBrain rejects the call", async () => {
    const client = new RecordingClient();
    client.result = {
      isError: true,
      content: [{ type: "text", text: "private" }],
    };
    const sink = new McpGbrainSink({ client, sourceId: "career-email" });

    await expect(sink.upsert(record())).rejects.toThrow("gbrain_put_failed");
  });

  test("accepts GBrain's idempotent skipped receipt as committed", async () => {
    const client = new RecordingClient();
    client.result = {
      content: [{ type: "text", text: '{"status":"skipped"}' }],
    };
    const sink = new McpGbrainSink({ client, sourceId: "career-email" });

    await expect(sink.upsert(record())).resolves.toMatchObject({
      status: "committed",
    });
  });

  test("fails closed on a malformed or undocumented GBrain receipt", async () => {
    const client = new RecordingClient();
    const sink = new McpGbrainSink({ client, sourceId: "career-email" });

    for (const result of [
      {},
      { content: [] },
      { content: [{ type: "text", text: "not-json" }] },
      { content: [{ type: "text", text: '{"status":"imported"}' }] },
    ]) {
      client.result = result;
      await expect(sink.upsert(record())).rejects.toThrow("gbrain_put_failed");
    }
  });
});
