import { readFile } from "node:fs/promises";
import { z } from "zod";

export const messengerTestScopeSchema = z
  .strictObject({
    merchantId: z.uuid(),
    conversationId: z.uuid(),
    startsAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .refine((scope) => {
    const duration = Date.parse(scope.expiresAt) - Date.parse(scope.startsAt);
    return duration > 0 && duration <= 15 * 60 * 1000;
  }, "A controlled Messenger test lasts at most fifteen minutes");
export type MessengerTestScope = z.infer<typeof messengerTestScopeSchema>;

export const messengerTestConfigSchema = z.strictObject({
  scope: messengerTestScopeSchema,
  ownerUserId: z.string().min(1).max(128),
  experimentConfigPath: z.string().min(1).max(1024),
  expectedCandidateFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  baselineCalls: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  maxCalls: z.number().int().min(1).max(12),
  catalog: z.unknown(),
});

export async function readMessengerTestConfiguration(
  source: Record<string, string | undefined> = process.env,
) {
  const path = source.FCOM_MESSENGER_TEST_CONFIG;
  if (!path) return undefined;
  try {
    return messengerTestConfigSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    throw new Error("Invalid controlled Messenger test configuration");
  }
}

export function messengerTestIncludes(
  scope: MessengerTestScope,
  merchantId: string,
  id: string,
  now = Date.now(),
) {
  return (
    scope.merchantId === merchantId &&
    scope.conversationId === id &&
    now >= Date.parse(scope.startsAt) &&
    now < Date.parse(scope.expiresAt)
  );
}
