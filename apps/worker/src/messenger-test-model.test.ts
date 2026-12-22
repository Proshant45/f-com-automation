import { expect, test } from "bun:test";
import type { ResponseModel } from "@fcom/agent/response";
import { boundMessengerTestModel } from "./messenger-test-model.ts";

test("controlled model admission preserves its call ceiling across worker restarts", async () => {
  let calls = 100;
  let invocations = 0;
  const ledger = { snapshot: () => ({ calls, halted: false }) };
  const model: ResponseModel = {
    async complete() {
      invocations++;
      calls++;
      return {
        kind: "final",
        proposal: { kind: "clarify", missing: "product", text: "Which shirt?" },
      };
    },
  };
  const config = { baselineCalls: 100, maxCalls: 1, expiresAt: new Date(2000).toISOString() };
  const input = { language: "en" as const, messages: [], exchanges: [], contextTruncated: false };
  await boundMessengerTestModel(model, ledger, config, () => 1000).complete(input, {
    signal: new AbortController().signal,
  });
  const restarted = boundMessengerTestModel(model, ledger, config, () => 1000);
  expect(() => restarted.complete(input, { signal: new AbortController().signal })).toThrow(
    "exhausted",
  );
  expect(invocations).toBe(1);
});

test("expiry, cancellation, halted accounting and reset counters prevent model calls", () => {
  let calls = 0;
  const model: ResponseModel = {
    async complete() {
      calls++;
      throw Error("Must not call");
    },
  };
  const config = { baselineCalls: 10, maxCalls: 2, expiresAt: new Date(2000).toISOString() };
  const input = { language: "en" as const, messages: [], exchanges: [], contextTruncated: false };
  const complete = (
    count: number,
    halted: boolean,
    now: number,
    signal = new AbortController().signal,
  ) =>
    boundMessengerTestModel(
      model,
      { snapshot: () => ({ calls: count, halted }) },
      config,
      () => now,
    ).complete(input, { signal });
  expect(() => complete(10, false, 2000)).toThrow("exhausted");
  expect(() => complete(10, false, 1000, AbortSignal.abort())).toThrow("exhausted");
  expect(() => complete(10, true, 1000)).toThrow("halted");
  expect(() => complete(9, false, 1000)).toThrow("config_changed");
  expect(calls).toBe(0);
});
