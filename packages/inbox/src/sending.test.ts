import { expect, test } from "bun:test";
import { createMessengerChannel, sendOnce } from "./sending.ts";

const action = {
  actionId: crypto.randomUUID(),
  pageId: "123",
  customerId: "456",
  text: "Synthetic staff reply",
};
test("Messenger uses server-bound Page, bearer header and standard RESPONSE without message tags", async () => {
  let calls = 0;
  const channel = createMessengerChannel(
    { pageId: "123", pageAccessToken: "synthetic-private-token", graphVersion: "v26.0" },
    async (input, init) => {
      calls++;
      expect(String(input)).toBe("https://graph.facebook.com/v26.0/123/messages");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer synthetic-private-token");
      expect(JSON.parse(String(init?.body))).toEqual({
        recipient: { id: "456" },
        messaging_type: "RESPONSE",
        message: { text: action.text },
      });
      expect(init?.redirect).toBe("error");
      return Response.json({ recipient_id: "456", message_id: "accepted-id" });
    },
  );
  expect(await sendOnce(channel, action)).toEqual({
    status: "accepted",
    providerMessageId: "accepted-id",
  });
  expect(await sendOnce(channel, { ...action, pageId: "999" })).toEqual({ status: "rejected" });
  expect(calls).toBe(1);
});
test("unknown receipts, server faults, cancellation and malformed responses never trigger automatic retries", async () => {
  for (const response of [
    Response.json({ recipient_id: "other", message_id: "id" }),
    Response.json({ message_id: "id" }),
    new Response("failure", { status: 503 }),
    new Response("bad-json"),
  ]) {
    let calls = 0;
    const channel = createMessengerChannel(
      { pageId: "123", pageAccessToken: "synthetic", graphVersion: "v26.0" },
      async () => {
        calls++;
        return response;
      },
    );
    expect(await sendOnce(channel, action)).toEqual({ status: "uncertain" });
    expect(calls).toBe(1);
  }
  let aborted = false;
  expect(
    await sendOnce(
      {
        send: async (_, { signal }) => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          return new Promise(() => {});
        },
      },
      action,
      5,
    ),
  ).toEqual({ status: "uncertain" });
  expect(aborted).toBe(true);
  expect(await sendOnce({ send: async () => ({ status: "accepted" }) }, action)).toEqual({
    status: "uncertain",
  });
});
test("explicit client rejection is distinct from an uncertain outcome", async () => {
  const channel = createMessengerChannel(
    { pageId: "123", pageAccessToken: "synthetic", graphVersion: "v26.0" },
    async () => new Response("rejected", { status: 403 }),
  );
  expect(await sendOnce(channel, action)).toEqual({ status: "rejected" });
});
