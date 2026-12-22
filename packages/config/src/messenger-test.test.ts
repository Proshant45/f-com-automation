import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  messengerTestConfigSchema,
  messengerTestIncludes,
  messengerTestScopeSchema,
  readMessengerTestConfiguration,
} from "./messenger-test.ts";

const scope = {
  merchantId: crypto.randomUUID(),
  conversationId: crypto.randomUUID(),
  startsAt: new Date(1000).toISOString(),
  expiresAt: new Date(2000).toISOString(),
};
test("a controlled test includes exactly one merchant/conversation within its expiry", () => {
  expect(messengerTestIncludes(scope, scope.merchantId, scope.conversationId, 1000)).toBe(true);
  expect(messengerTestIncludes(scope, crypto.randomUUID(), scope.conversationId, 1500)).toBe(false);
  expect(messengerTestIncludes(scope, scope.merchantId, crypto.randomUUID(), 1500)).toBe(false);
  expect(messengerTestIncludes(scope, scope.merchantId, scope.conversationId, 999)).toBe(false);
  expect(messengerTestIncludes(scope, scope.merchantId, scope.conversationId, 2000)).toBe(false);
  expect(messengerTestScopeSchema.safeParse({ ...scope, expiresAt: scope.startsAt }).success).toBe(
    false,
  );
  expect(
    messengerTestScopeSchema.safeParse({ ...scope, expiresAt: new Date(901001).toISOString() })
      .success,
  ).toBe(false);
});
test("private controlled-test configuration is opt-in, bounded and does not expose invalid content", async () => {
  expect(await readMessengerTestConfiguration({})).toBeUndefined();
  const config = {
    scope,
    ownerUserId: "synthetic-owner",
    experimentConfigPath: "/private/config.json",
    expectedCandidateFingerprint: "a".repeat(64),
    baselineCalls: 100,
    maxCalls: 12,
    catalog: {},
  };
  expect(messengerTestConfigSchema.safeParse({ ...config, maxCalls: 13 }).success).toBe(false);
  const directory = await mkdtemp(join(tmpdir(), "fcom-controlled-config-"));
  const path = join(directory, "config.json");
  try {
    await writeFile(path, JSON.stringify(config), { mode: 0o600 });
    expect(await readMessengerTestConfiguration({ FCOM_MESSENGER_TEST_CONFIG: path })).toEqual(
      config,
    );
    await writeFile(path, '{"secret":"private-test-content",');
    await expect(
      readMessengerTestConfiguration({ FCOM_MESSENGER_TEST_CONFIG: path }),
    ).rejects.toThrow("Invalid controlled Messenger test configuration");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
