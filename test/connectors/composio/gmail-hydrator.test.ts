import { describe, expect, test } from "bun:test";
import {
  ComposioGmailHydrator,
  type ComposioToolExecutor,
} from "../../../src/connectors/composio/gmail/hydrator";

class RecordingExecutor implements ComposioToolExecutor {
  calls: Array<{ slug: string; input: Record<string, unknown> }> = [];
  result: unknown = {
    successful: true,
    data: {
      sender: "Recruiter Example <recruiter@example.test>",
      to: "Candidate Example <candidate@example.test>",
      subject: "Synthetic interview invitation",
      labelIds: ["INBOX"],
      threadId: "thread-1",
      messageId: "rfc-message-id-1",
      messageText: "Synthetic body",
      messageTimestamp: "2026-07-30T11:59:00Z",
    },
  };

  async execute(
    slug: string,
    input: Record<string, unknown>,
  ): Promise<unknown> {
    this.calls.push({ slug, input });
    return this.result;
  }
}

describe("Composio Gmail hydrator", () => {
  test("fetches a Gmail message using the exact routed connected account", async () => {
    const executor = new RecordingExecutor();
    const hydrator = new ComposioGmailHydrator(executor);

    const message = await hydrator.getMessage(
      "user-synthetic-1",
      "ca-synthetic-1",
      "gmail-message-1",
    );

    expect(executor.calls).toEqual([
      {
        slug: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
        input: {
          userId: "user-synthetic-1",
          connectedAccountId: "ca-synthetic-1",
          version: "00000000_00",
          arguments: { message_id: "gmail-message-1", format: "full" },
        },
      },
    ]);
    expect(message).toMatchObject({
      id: "gmail-message-1",
      thread_id: "thread-1",
      message_text: "Synthetic body",
    });
  });

  test("returns a safe error code instead of the provider response", async () => {
    const executor = new RecordingExecutor();
    executor.result = {
      successful: false,
      error: "private provider response and token",
    };
    const hydrator = new ComposioGmailHydrator(executor);

    await expect(
      hydrator.getMessage(
        "user-synthetic-1",
        "ca-synthetic-1",
        "gmail-message-1",
      ),
    ).rejects.toThrow("composio_gmail_hydration_failed");
  });
});
