import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const opaqueId = z.string().min(1).max(512);
const envelopeSchema = z.object({
  object: z.literal("page"),
  entry: z
    .array(
      z.object({
        id: opaqueId,
        messaging: z.array(z.unknown()).max(1000).optional(),
      }),
    )
    .max(100),
});
const messageEventSchema = z.object({
  sender: z.object({ id: opaqueId }),
  recipient: z.object({ id: opaqueId }),
  timestamp: z.number().int().min(0).max(253402300799999),
  message: z.object({
    mid: opaqueId,
    text: z.string().max(20000).optional(),
    attachments: z.array(z.unknown()).max(100).optional(),
  }),
});
const eventKindSchema = z.object({
  message: z.object({ is_echo: z.boolean().optional() }).optional(),
});
export type IncomingMessage = {
  pageId: string;
  messageId: string;
  customerId: string;
  sentAt: Date;
  text: string | null;
  attachmentCount: number;
};

export function verifySignature(body: Buffer, signature: string | undefined, appSecret: string) {
  if (!signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", appSecret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"));
}

export function verifyChallengeToken(candidate: string, expected: string) {
  return timingSafeEqual(
    createHash("sha256").update(candidate).digest(),
    createHash("sha256").update(expected).digest(),
  );
}

export function parseMessages(body: Buffer): IncomingMessage[] {
  const parsed: unknown = JSON.parse(body.toString("utf8"));
  const envelope = envelopeSchema.parse(parsed);
  const messages: IncomingMessage[] = [];
  for (const entry of envelope.entry) {
    for (const value of entry.messaging ?? []) {
      const kind = eventKindSchema.parse(value);
      // Delivery/read/postback notifications and Page echoes are outside this slice.
      if (!kind.message || kind.message.is_echo) continue;
      const event = messageEventSchema.parse(value);
      if (event.recipient.id !== entry.id) throw new Error("Webhook recipient mismatch");
      if (event.sender.id === entry.id) continue;
      messages.push({
        pageId: entry.id,
        messageId: event.message.mid,
        customerId: event.sender.id,
        sentAt: new Date(event.timestamp),
        text: event.message.text ?? null,
        attachmentCount: event.message.attachments?.length ?? 0,
      });
      if (messages.length > 1000) throw new Error("Webhook batch too large");
    }
  }
  return messages;
}

export type PageVerificationConfig = {
  pageId: string;
  appId: string;
  pageAccessToken: string;
  graphVersion: string;
};
export class PageVerificationError extends Error {
  constructor(
    public readonly reason:
      | "provider_unavailable"
      | "provider_rejected"
      | "invalid_response"
      | "page_mismatch"
      | "subscription_missing",
  ) {
    super(`Page verification failed: ${reason}`);
  }
}

// No writes or messages are sent. Tokens stay in request headers, never URLs.
export async function verifyPage(config: PageVerificationConfig, request: typeof fetch = fetch) {
  if (
    !/^\d+$/.test(config.pageId) ||
    !/^\d+$/.test(config.appId) ||
    !/^v\d+\.0$/.test(config.graphVersion)
  )
    throw new PageVerificationError("invalid_response");
  const signal = AbortSignal.timeout(8000);
  async function read(path: string, params: Record<string, string>) {
    try {
      const url = new URL(`https://graph.facebook.com/${config.graphVersion}/${path}`);
      url.search = new URLSearchParams(params).toString();
      const response = await request(url, {
        headers: { authorization: `Bearer ${config.pageAccessToken}` },
        signal,
        redirect: "error",
      });
      if (!response.ok)
        throw new PageVerificationError(
          response.status >= 500 || response.status === 429
            ? "provider_unavailable"
            : "provider_rejected",
        );
      const result: unknown = await response.json();
      return result;
    } catch (error) {
      if (error instanceof PageVerificationError) throw error;
      throw new PageVerificationError("provider_unavailable");
    }
  }
  const page = z
    .object({ id: opaqueId, name: z.string().min(1).max(500) })
    .safeParse(await read("me", { fields: "id,name" }));
  if (!page.success) throw new PageVerificationError("invalid_response");
  if (page.data.id !== config.pageId) throw new PageVerificationError("page_mismatch");
  const subscriptionSchema = z.object({
    data: z.array(z.object({ id: opaqueId, subscribed_fields: z.array(z.string()).optional() })),
    paging: z
      .object({
        cursors: z.object({ after: z.string().max(2048).optional() }).optional(),
        next: z.string().optional(),
      })
      .optional(),
  });
  let after: string | undefined;
  for (let batch = 0; batch < 5; batch++) {
    const subscriptions = subscriptionSchema.safeParse(
      await read(`${config.pageId}/subscribed_apps`, {
        fields: "id,subscribed_fields",
        limit: "100",
        ...(after ? { after } : {}),
      }),
    );
    if (!subscriptions.success) throw new PageVerificationError("invalid_response");
    if (
      subscriptions.data.data.some(
        (app) => app.id === config.appId && app.subscribed_fields?.includes("messages"),
      )
    )
      return { pageId: page.data.id, pageName: page.data.name, appId: config.appId };
    if (!subscriptions.data.paging?.next || !subscriptions.data.paging.cursors?.after) break;
    after = subscriptions.data.paging.cursors.after;
  }
  throw new PageVerificationError("subscription_missing");
}
