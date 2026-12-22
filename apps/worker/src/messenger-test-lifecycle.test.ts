import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { stopTestOnFenceFailure } from "./messenger-test-lifecycle.ts";

test("a checked-out fence connection failure cancels work without an unhandled error", () => {
  const client = new EventEmitter();
  const stop = new AbortController();
  const reported: Error[] = [];
  stopTestOnFenceFailure(client, stop, (error) => reported.push(error));
  const failure = new Error("Synthetic connection failure");
  expect(() => client.emit("error", failure)).not.toThrow();
  expect(stop.signal.aborted).toBe(true);
  // Driver shutdown can emit again after the first disconnect. The listener
  // must remain attached until the owner destroys the connection.
  expect(() => client.emit("error", failure)).not.toThrow();
  expect(reported).toEqual([failure, failure]);
});
