import {
  type CanonicalRecord,
  deterministicSlug,
} from "../core/canonical-record";

export interface McpToolClient {
  callTool(name: string, arguments_: Record<string, unknown>): Promise<unknown>;
}

export type GbrainReceipt = {
  status: "committed";
  slug: string;
};

export class McpGbrainSink {
  readonly #client: McpToolClient;
  readonly #sourceId: string;

  constructor({
    client,
    sourceId,
  }: { client: McpToolClient; sourceId: string }) {
    if (sourceId.trim().length === 0) throw new Error("sourceId is required");
    this.#client = client;
    this.#sourceId = sourceId;
  }

  async upsert(record: CanonicalRecord): Promise<GbrainReceipt> {
    if (record.targetSourceId !== this.#sourceId) {
      throw new Error("source_route_mismatch");
    }

    const slug = deterministicSlug(record);
    const result = await this.#client.callTool("put_page", {
      slug,
      content: record.markdown,
    });
    if (!isSuccessfulPutPageReceipt(result)) {
      throw new Error("gbrain_put_failed");
    }

    return { status: "committed", slug };
  }
}

function isSuccessfulPutPageReceipt(value: unknown): boolean {
  if (
    value === null ||
    typeof value !== "object" ||
    ("isError" in value && value.isError === true) ||
    !("content" in value) ||
    !Array.isArray(value.content)
  ) {
    return false;
  }

  return value.content.some((item) => {
    if (
      item === null ||
      typeof item !== "object" ||
      !("type" in item) ||
      item.type !== "text" ||
      !("text" in item) ||
      typeof item.text !== "string"
    ) {
      return false;
    }
    try {
      const receipt: unknown = JSON.parse(item.text);
      return (
        receipt !== null &&
        typeof receipt === "object" &&
        "status" in receipt &&
        (receipt.status === "created_or_updated" ||
          receipt.status === "skipped")
      );
    } catch {
      return false;
    }
  });
}
