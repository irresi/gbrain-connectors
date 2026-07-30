import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type McpCallInput = {
  name: string;
  arguments: Record<string, unknown>;
};

export interface ConnectedMcpClient {
  callTool(input: McpCallInput): Promise<unknown>;
  close(): Promise<void>;
}

export type McpConnectionConfiguration = {
  url: string;
  bearerToken: string;
};

export type McpConnect = (
  configuration: McpConnectionConfiguration,
) => Promise<ConnectedMcpClient>;

export class HttpMcpToolClient {
  readonly #configuration: McpConnectionConfiguration;
  readonly #connect: McpConnect;

  constructor({
    url,
    bearerToken,
    connect = connectOfficialClient,
  }: McpConnectionConfiguration & { connect?: McpConnect }) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("invalid_gbrain_mcp_url");
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(
      parsed.hostname,
    );
    if (
      parsed.protocol !== "https:" &&
      !(parsed.protocol === "http:" && loopback)
    ) {
      throw new Error("invalid_gbrain_mcp_url");
    }
    if (bearerToken.length === 0)
      throw new Error("missing_gbrain_bearer_token");

    this.#configuration = { url: parsed.toString(), bearerToken };
    this.#connect = connect;
  }

  async callTool(
    name: string,
    arguments_: Record<string, unknown>,
  ): Promise<unknown> {
    const client = await this.#connect(this.#configuration);
    try {
      return await client.callTool({ name, arguments: arguments_ });
    } finally {
      await client.close();
    }
  }
}

async function connectOfficialClient({
  url,
  bearerToken,
}: McpConnectionConfiguration): Promise<ConnectedMcpClient> {
  const client = new Client({ name: "gbrain-connectors", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: { Authorization: `Bearer ${bearerToken}` },
    },
  });
  await client.connect(transport);
  return client;
}
