import { expect, test } from "bun:test";
import { readInbox } from "./inbox-request.ts";

test("network failures give staff a recovery action without exposing transport details", async () => {
  const request: typeof fetch = Object.assign(
    async () => {
      throw new TypeError("Failed to fetch internal transport details");
    },
    { preconnect() {} },
  );
  await expect(readInbox("/api/inbox", new AbortController().signal, request)).rejects.toThrow(
    "The inbox couldn’t be reached. Check your connection and try again.",
  );
});

test("cancelled inbox reads retain their cancellation outcome", async () => {
  const controller = new AbortController();
  const cancelled = new DOMException("Cancelled", "AbortError");
  controller.abort(cancelled);
  const request: typeof fetch = Object.assign(
    async () => {
      throw cancelled;
    },
    { preconnect() {} },
  );
  await expect(readInbox("/api/inbox", controller.signal, request)).rejects.toBe(cancelled);
});
