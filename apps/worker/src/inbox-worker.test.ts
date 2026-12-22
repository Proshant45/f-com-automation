import { expect, test } from "bun:test";
import { consumeInbox } from "./inbox-worker.ts";

test("shutdown waits for the in-flight assignment and accepts no further work", async () => {
  const stop = new AbortController();
  const entered = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<null>();
  let calls = 0;
  let stopped = false;
  const loop = consumeInbox(
    {
      processNext: async () => {
        calls++;
        entered.resolve();
        return committed.promise;
      },
    },
    stop.signal,
    () => {
      throw new Error("Unexpected failure");
    },
  ).then(() => {
    stopped = true;
  });
  await entered.promise;
  stop.abort();
  expect(stopped).toBe(false);
  committed.resolve(null);
  await loop;
  expect(stopped).toBe(true);
  expect(calls).toBe(1);
});

test("permanent faults stop the consumer and preserve the original error", async () => {
  const failure = new Error("synthetic fault");
  const reported: unknown[] = [];
  await expect(
    consumeInbox(
      {
        processNext: async () => {
          throw failure;
        },
      },
      new AbortController().signal,
      (error) => reported.push(error),
    ),
  ).rejects.toBe(failure);
  expect(reported).toEqual([failure]);
});

test("shutdown cancels backoff after a transient database fault", async () => {
  const failure = Object.assign(new Error("synthetic connection fault"), { code: "ECONNRESET" });
  const stop = new AbortController();
  let calls = 0;
  await consumeInbox(
    {
      processNext: async () => {
        calls++;
        throw failure;
      },
    },
    stop.signal,
    () => stop.abort(),
  );
  expect(calls).toBe(1);
});
