import { createHash } from "node:crypto";

export type CanonicalRecord = {
  connector: string;
  accountId: string;
  objectType: string;
  externalId: string;
  observedAt: string;
  updatedAt: string;
  deletedAt?: string;
  targetSourceId: string;
  title: string;
  markdown: string;
  metadata: Record<string, unknown>;
  payloadDigest: string;
};

export type CanonicalRecordInput = Omit<CanonicalRecord, "payloadDigest">;

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function required(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${field} is required`);
  }
}

function isoTimestamp(value: string, field: string): void {
  if (!ISO_8601.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be an ISO-8601 timestamp`);
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function createCanonicalRecord(
  input: CanonicalRecordInput,
): CanonicalRecord {
  for (const [field, value] of [
    ["connector", input.connector],
    ["accountId", input.accountId],
    ["objectType", input.objectType],
    ["externalId", input.externalId],
    ["targetSourceId", input.targetSourceId],
    ["title", input.title],
    ["markdown", input.markdown],
  ] as const) {
    required(value, field);
  }

  isoTimestamp(input.observedAt, "observedAt");
  isoTimestamp(input.updatedAt, "updatedAt");
  if (input.deletedAt !== undefined) {
    isoTimestamp(input.deletedAt, "deletedAt");
  }

  const payloadDigest = createHash("sha256")
    .update(
      stableJson({
        deletedAt: input.deletedAt ?? null,
        markdown: input.markdown,
        metadata: input.metadata,
        title: input.title,
        updatedAt: input.updatedAt,
      }),
    )
    .digest("hex");

  return { ...input, payloadDigest };
}

function segment(value: string): string {
  return encodeURIComponent(value).replaceAll(".", "%2E");
}

export function canonicalIdentity(record: CanonicalRecord): string {
  return [
    record.connector,
    record.accountId,
    record.objectType,
    record.externalId,
  ]
    .map(segment)
    .join(":");
}

export function deterministicSlug(record: CanonicalRecord): string {
  return [
    "connectors",
    record.connector,
    record.accountId,
    record.objectType,
    record.externalId,
  ]
    .map(segment)
    .join("/");
}
