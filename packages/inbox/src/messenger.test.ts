import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { parseMessages, verifyPage, verifySignature } from "./messenger.ts";

const secret = "synthetic-app-secret";
const event = {
  sender: { id: "customer-opaque" },
  recipient: { id: "123" },
  timestamp: 1700000000000,
  message: { mid: "m-one", text: "দাম কত?" },
};
describe("Messenger adapter", () => {
  test("verifies exact raw bytes and rejects malformed or missing signatures", () => {
    const body = Buffer.from('{ "text": "বাংলা" }');
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(verifySignature(body, signature, secret)).toBe(true);
    for (const value of [
      undefined,
      "",
      "sha256=00",
      `sha1=${"a".repeat(64)}`,
      `sha256=${"z".repeat(64)}`,
    ])
      expect(verifySignature(body, value, secret)).toBe(false);
    expect(verifySignature(Buffer.from('{"text":"বাংলা"}'), signature, secret)).toBe(false);
  });
  test("normalizes every message in a batch and ignores echoes and receipts", () => {
    const messages = parseMessages(
      Buffer.from(
        JSON.stringify({
          object: "page",
          entry: [
            {
              id: "123",
              messaging: [
                event,
                {
                  ...event,
                  message: {
                    mid: "m-two",
                    attachments: [
                      { type: "image", payload: { url: "https://untrusted.invalid/asset" } },
                    ],
                  },
                },
                { ...event, message: { is_echo: true } },
                { delivery: { mids: ["m-one"] } },
              ],
            },
            {
              id: "456",
              messaging: [
                {
                  ...event,
                  recipient: { id: "456" },
                  message: { mid: "m-three", text: "Second page" },
                },
              ],
            },
          ],
        }),
      ),
    );
    expect(messages).toHaveLength(3);
    expect(messages[0]?.text).toBe("দাম কত?");
    expect(messages[1]).toMatchObject({ text: null, attachmentCount: 1 });
    expect(JSON.stringify(messages)).not.toContain("untrusted.invalid");
  });
  test("rejects invalid identifiers, mismatched recipient, timestamps and envelopes", () => {
    for (const value of [
      null,
      { object: "instagram", entry: [] },
      {
        object: "page",
        entry: [{ id: "123", messaging: [{ ...event, recipient: { id: "456" } }] }],
      },
      {
        object: "page",
        entry: [{ id: "123", messaging: [{ ...event, timestamp: "1700000000000" }] }],
      },
      {
        object: "page",
        entry: [{ id: "123", messaging: [{ ...event, message: { text: "missing id" } }] }],
      },
    ])
      expect(() => parseMessages(Buffer.from(JSON.stringify(value)))).toThrow();
  });

  const config = {
    pageId: "123",
    appId: "456",
    pageAccessToken: "synthetic-page-token",
    graphVersion: "v25.0",
  };
  function responses(values: Response[]): typeof fetch {
    // Bun's fetch has a preconnect method; preserve its type while replacing I/O.
    return Object.assign(
      async (input: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) => {
        expect(String(input)).toStartWith("https://graph.facebook.com/v25.0/");
        expect(String(input)).not.toContain(config.pageAccessToken);
        expect(options?.signal).toBeInstanceOf(AbortSignal);
        expect(options?.redirect).toBe("error");
        expect(new Headers(options?.headers).get("authorization")).toBe(
          `Bearer ${config.pageAccessToken}`,
        );
        const response = values.shift();
        if (!response) throw new Error("Unexpected request");
        return response;
      },
      { preconnect: fetch.preconnect },
    );
  }
  test("requires matching Page identity and messages subscription for this app", async () => {
    expect(
      await verifyPage(
        config,
        responses([
          Response.json({ id: "123", name: "Synthetic Page" }),
          Response.json({ data: [{ id: "456", subscribed_fields: ["messages"] }] }),
        ]),
      ),
    ).toEqual({ pageId: "123", pageName: "Synthetic Page", appId: "456" });
    await expect(
      verifyPage(config, responses([Response.json({ id: "999", name: "Other" })])),
    ).rejects.toMatchObject({ reason: "page_mismatch" });
    await expect(
      verifyPage(
        config,
        responses([
          Response.json({ id: "123", name: "Page" }),
          Response.json({ data: [{ id: "456", subscribed_fields: ["feed"] }] }),
        ]),
      ),
    ).rejects.toMatchObject({ reason: "subscription_missing" });
    await expect(
      verifyPage(config, responses([Response.json({ secret: "synthetic" }, { status: 401 })])),
    ).rejects.toMatchObject({ reason: "provider_rejected" });
    await expect(
      verifyPage(config, responses([Response.json({ invalid: true })])),
    ).rejects.toMatchObject({ reason: "invalid_response" });
  });
  test("provider failures and timeouts omit credentials and raw payloads", async () => {
    const request = Object.assign(
      async () => {
        throw new Error("synthetic-page-token raw response");
      },
      { preconnect: fetch.preconnect },
    );
    await expect(verifyPage(config, request)).rejects.toMatchObject({
      message: "Page verification failed: provider_unavailable",
    });
  });
});
