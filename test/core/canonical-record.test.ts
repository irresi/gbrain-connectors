import { describe, expect, test } from "bun:test";
import {
  canonicalIdentity,
  createCanonicalRecord,
  deterministicSlug,
} from "../../src/core/canonical-record";

describe("canonical records", () => {
  test("builds a stable identity and slug from provider-owned identity", () => {
    const record = createCanonicalRecord({
      connector: "composio",
      accountId: "account-a",
      objectType: "gmail-message",
      externalId: "message/123",
      observedAt: "2026-07-30T12:00:00.000Z",
      updatedAt: "2026-07-30T11:59:00.000Z",
      targetSourceId: "career-email",
      title: "Synthetic interview invitation",
      markdown: "# Synthetic interview invitation\n",
      metadata: { threadId: "thread-1" },
    });

    expect(canonicalIdentity(record)).toBe(
      "composio:account-a:gmail-message:message%2F123",
    );
    expect(deterministicSlug(record)).toBe(
      "connectors/composio/account-a/gmail-message/message%2F123",
    );
    expect(record.payloadDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  test("encodes traversal-like provider identifiers as opaque slug segments", () => {
    const record = createCanonicalRecord({
      connector: "composio",
      accountId: "account-a",
      objectType: "gmail-message",
      externalId: "../message",
      observedAt: "2026-07-30T12:00:00.000Z",
      updatedAt: "2026-07-30T11:59:00.000Z",
      targetSourceId: "career-email",
      title: "Synthetic message",
      markdown: "# Synthetic message\n",
      metadata: {},
    });

    expect(deterministicSlug(record)).toEndWith("/%2E%2E%2Fmessage");
    expect(deterministicSlug(record)).not.toContain("../");
  });

  test("isolates identical provider object ids across accounts", () => {
    const base = {
      connector: "composio",
      objectType: "gmail-message",
      externalId: "same-message-id",
      observedAt: "2026-07-30T12:00:00.000Z",
      updatedAt: "2026-07-30T11:59:00.000Z",
      targetSourceId: "career-email",
      title: "Synthetic message",
      markdown: "# Synthetic message\n",
      metadata: {},
    };
    const first = createCanonicalRecord({ ...base, accountId: "account-a" });
    const second = createCanonicalRecord({ ...base, accountId: "account-b" });

    expect(deterministicSlug(first)).not.toBe(deterministicSlug(second));
  });

  test("fails closed when a target source is missing", () => {
    expect(() =>
      createCanonicalRecord({
        connector: "composio",
        accountId: "account-a",
        objectType: "gmail-message",
        externalId: "message-123",
        observedAt: "2026-07-30T12:00:00.000Z",
        updatedAt: "2026-07-30T11:59:00.000Z",
        targetSourceId: "",
        title: "Synthetic message",
        markdown: "# Synthetic message\n",
        metadata: {},
      }),
    ).toThrow("targetSourceId is required");
  });

  test("rejects invalid timestamps instead of accepting ambiguous dates", () => {
    expect(() =>
      createCanonicalRecord({
        connector: "composio",
        accountId: "account-a",
        objectType: "gmail-message",
        externalId: "message-123",
        observedAt: "last Thursday",
        updatedAt: "2026-07-30T11:59:00.000Z",
        targetSourceId: "career-email",
        title: "Synthetic message",
        markdown: "# Synthetic message\n",
        metadata: {},
      }),
    ).toThrow("observedAt must be an ISO-8601 timestamp");
  });
});
