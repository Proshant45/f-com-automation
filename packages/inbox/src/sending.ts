import { z } from "zod";

export const sendResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("accepted"), providerMessageId: z.string().min(1).max(512) }),
  z.object({ status: z.literal("rejected") }),
  z.object({ status: z.literal("uncertain") }),
]);
export type SendResult = z.infer<typeof sendResultSchema>;
export interface MessageChannel {
  send(
    action: { actionId: string; pageId: string; customerId: string; text: string },
    options: { signal: AbortSignal },
  ): Promise<unknown>;
}

// A deadline is uncertain even if a transport ignores cancellation or resolves
// later. A stable local action ID prevents retries; Messenger has no documented
// exactly-once key here. Never automatically retry a timeout or 5xx response.
export async function sendOnce(
  channel: MessageChannel,
  action: Parameters<MessageChannel["send"]>[0],
  timeoutMs = 5000,
): Promise<SendResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<SendResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ status: "uncertain" });
      }, timeoutMs);
    });
    const response = await Promise.race([
      channel.send(action, { signal: controller.signal }),
      timedOut,
    ]);
    const result = sendResultSchema.safeParse(response);
    return result.success ? result.data : { status: "uncertain" };
  } catch {
    return { status: "uncertain" };
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

export function createMessengerChannel(
  config: { pageId: string; pageAccessToken: string; graphVersion: string },
  request: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
): MessageChannel {
  const settings = z
    .object({
      pageId: z.string().regex(/^\d+$/),
      pageAccessToken: z.string().min(1),
      graphVersion: z.string().regex(/^v\d+\.0$/),
    })
    .parse(config);
  return {
    async send(action, { signal }) {
      if (action.pageId !== settings.pageId) return { status: "rejected" };
      const response = await request(
        `https://graph.facebook.com/${settings.graphVersion}/${settings.pageId}/messages`,
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Authorization: `Bearer ${settings.pageAccessToken}`,
            "Content-Type": "application/json",
          },
          // Standard-window replies only. Never apply HUMAN_AGENT to generated text.
          body: JSON.stringify({
            recipient: { id: action.customerId },
            messaging_type: "RESPONSE",
            message: { text: action.text },
          }),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return {
          status: response.status >= 500 || response.status === 429 ? "uncertain" : "rejected",
        };
      }
      const reader = response.body?.getReader();
      if (!reader) return { status: "uncertain" };
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 16384) return { status: "uncertain" };
          chunks.push(part.value);
        }
        const result = z
          .object({ recipient_id: z.string(), message_id: z.string().min(1).max(512) })
          .safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        return result.success && result.data.recipient_id === action.customerId
          ? { status: "accepted", providerMessageId: result.data.message_id }
          : { status: "uncertain" };
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
  };
}
