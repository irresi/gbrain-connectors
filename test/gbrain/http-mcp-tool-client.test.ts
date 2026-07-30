import { describe, expect, test } from "bun:test";
import {
  type ConnectedMcpClient,
  HttpMcpToolClient,
} from "../../src/gbrain/http-mcp-tool-client";

describe("HTTP MCP tool client", () => {
  test("connects with the configured bearer for one short-lived call", async () => {
    const observed: Array<{ url: string; bearerToken: string }> = [];
    let closed = false;
    const connected: ConnectedMcpClient = {
      callTool: async (input) => ({ input }),
      close: async () => {
        closed = true;
      },
    };
    const client = new HttpMcpToolClient({
      url: "https://brain.example.test/mcp",
      bearerToken: "synthetic-token",
      connect: async (configuration) => {
        observed.push(configuration);
        return connected;
      },
    });

    const result = await client.callTool("put_page", { slug: "synthetic" });

    expect(observed).toEqual([
      {
        url: "https://brain.example.test/mcp",
        bearerToken: "synthetic-token",
      },
    ]);
    expect(result).toEqual({
      input: { name: "put_page", arguments: { slug: "synthetic" } },
    });
    expect(closed).toBeTrue();
  });

  test("does not include the bearer value in configuration errors", () => {
    let error: unknown;
    try {
      new HttpMcpToolClient({
        url: "not a URL",
        bearerToken: "never-log-this-token",
      });
    } catch (caught) {
      error = caught;
    }

    expect(String(error)).toContain("invalid_gbrain_mcp_url");
    expect(String(error)).not.toContain("never-log-this-token");
  });

  test("rejects plaintext remote MCP endpoints before attaching a bearer", () => {
    let error: unknown;
    try {
      new HttpMcpToolClient({
        url: "http://gbrain.example.test/mcp",
        bearerToken: "private-token-value",
      });
    } catch (caught) {
      error = caught;
    }

    expect(String(error)).toContain("invalid_gbrain_mcp_url");
    expect(String(error)).not.toContain("private-token-value");
  });
});
