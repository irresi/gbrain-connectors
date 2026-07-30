import { describe, expect, test } from "bun:test";
import { normalizeGmailMessage } from "../../../src/connectors/composio/gmail/normalize";

const message = {
  id: "gmail-message-1",
  message_id: "rfc-message-id-1",
  thread_id: "gmail-thread-1",
  subject: "Synthetic interview invitation",
  sender: "Recruiter Example <recruiter@example.test>",
  to: "Candidate Example <candidate@example.test>",
  message_timestamp: "2026-07-30T11:59:00Z",
  message_text: "This is a synthetic fixture body.",
  label_ids: ["INBOX", "IMPORTANT"],
};

describe("Composio Gmail normalization", () => {
  test("normalizes provider identity and provenance without retaining the body by default", () => {
    const record = normalizeGmailMessage({
      accountId: "ca-synthetic",
      targetSourceId: "career-email",
      observedAt: "2026-07-30T12:00:00.000Z",
      message,
    });

    expect(record.externalId).toBe("gmail-message-1");
    expect(record.title).toBe("Synthetic interview invitation");
    expect(record.metadata).toEqual({
      labels: ["INBOX", "IMPORTANT"],
      messageId: "rfc-message-id-1",
      sourceUri: "gmail://ca-synthetic/messages/gmail-message-1",
      threadId: "gmail-thread-1",
    });
    expect(record.markdown).toContain("Recruiter Example");
    expect(record.markdown).not.toContain("synthetic fixture body");
    expect(JSON.stringify(record.metadata)).not.toContain(
      "synthetic fixture body",
    );
  });

  test("includes a message body only when explicitly configured", () => {
    const record = normalizeGmailMessage({
      accountId: "ca-synthetic",
      targetSourceId: "career-email",
      observedAt: "2026-07-30T12:00:00.000Z",
      contentMode: "body",
      message,
    });

    expect(record.markdown).toContain("This is a synthetic fixture body.");
  });

  test("renders untrusted email fields as inert Markdown", () => {
    const record = normalizeGmailMessage({
      accountId: "ca-synthetic",
      targetSourceId: "career-email",
      observedAt: "2026-07-30T12:00:00.000Z",
      contentMode: "body",
      message: {
        ...message,
        subject: "![tracking](https://tracker.example.test/pixel)",
        sender: '<img src="https://tracker.example.test/sender">',
        message_text:
          "![pixel](https://tracker.example.test/body)\n<script>alert(1)</script>",
      },
    });

    expect(record.markdown).not.toContain("\n# ![");
    expect(record.markdown).not.toContain("- **From:** <img");
    expect(record.markdown).toContain(
      "    ![pixel](https://tracker.example.test/body)",
    );
    expect(record.markdown).toContain("    <script>alert(1)</script>");
  });

  test("rejects a payload without a raw Gmail id", () => {
    expect(() =>
      normalizeGmailMessage({
        accountId: "ca-synthetic",
        targetSourceId: "career-email",
        observedAt: "2026-07-30T12:00:00.000Z",
        message: { ...message, id: "" },
      }),
    ).toThrow("invalid_gmail_message");
  });
});
