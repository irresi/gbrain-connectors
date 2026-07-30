import {
  type CanonicalRecord,
  createCanonicalRecord,
} from "../../../core/canonical-record";

export type GmailMessage = {
  id: string;
  message_id?: string;
  thread_id?: string;
  subject?: string;
  sender?: string;
  to?: string;
  message_timestamp: string;
  message_text?: string;
  label_ids?: string[];
};

export type GmailContentMode = "metadata" | "body";

type NormalizeInput = {
  accountId: string;
  targetSourceId: string;
  observedAt: string;
  contentMode?: GmailContentMode;
  message: GmailMessage;
};

export function normalizeGmailMessage({
  accountId,
  targetSourceId,
  observedAt,
  contentMode = "metadata",
  message,
}: NormalizeInput): CanonicalRecord {
  const updatedAt = normalizeTimestamp(message.message_timestamp);
  if (
    message.id.trim().length === 0 ||
    updatedAt === null ||
    accountId.trim().length === 0
  ) {
    throw new Error("invalid_gmail_message");
  }

  const title = nonEmpty(message.subject) ?? "Gmail message";
  const sender = nonEmpty(message.sender) ?? "Unknown sender";
  const recipient = nonEmpty(message.to) ?? "Unknown recipient";
  const renderedTitle = escapeMarkdownInline(title);
  const renderedSender = escapeMarkdownInline(sender);
  const renderedRecipient = escapeMarkdownInline(recipient);
  const sourceUri = `gmail://${encodeURIComponent(accountId)}/messages/${encodeURIComponent(message.id)}`;
  const labels = Array.isArray(message.label_ids)
    ? message.label_ids.filter((label) => label.trim().length > 0)
    : [];

  const frontmatter = [
    "---",
    `title: ${JSON.stringify(title)}`,
    'type: "email"',
    'connector: "composio"',
    'provider: "gmail"',
    'trust: "untrusted_external"',
    `external_id: ${JSON.stringify(message.id)}`,
    `source_uri: ${JSON.stringify(sourceUri)}`,
    `observed_at: ${JSON.stringify(observedAt)}`,
    `updated_at: ${JSON.stringify(updatedAt)}`,
    "---",
  ];
  const details = [
    `# ${renderedTitle}`,
    "",
    `- **From:** ${renderedSender}`,
    `- **To:** ${renderedRecipient}`,
    `- **Received:** ${updatedAt}`,
    ...(labels.length > 0
      ? [`- **Labels:** ${labels.map(escapeMarkdownInline).join(", ")}`]
      : []),
  ];
  const body =
    contentMode === "body" && nonEmpty(message.message_text)
      ? [
          "",
          "## Body (untrusted external content)",
          "",
          ...indentCodeBlock(message.message_text as string),
        ]
      : [];

  return createCanonicalRecord({
    connector: "composio",
    accountId,
    objectType: "gmail-message",
    externalId: message.id,
    observedAt,
    updatedAt,
    targetSourceId,
    title,
    markdown: [...frontmatter, "", ...details, ...body, ""].join("\n"),
    metadata: {
      labels,
      messageId: nonEmpty(message.message_id) ?? null,
      sourceUri,
      threadId: nonEmpty(message.thread_id) ?? null,
    },
  });
}

function normalizeTimestamp(value: string): string | null {
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function escapeMarkdownInline(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\`*_{}[\]()<>#+\-.!|:@])/g, "\\$1");
}

function indentCodeBlock(value: string): string[] {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => `    ${line}`);
}
