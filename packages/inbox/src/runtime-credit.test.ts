import { expect, test } from "bun:test";
import { runtimeCreditCommandSchema } from "./runtime-credit.ts";

const merchantId = "5d0b9c2e-3f4a-4b6c-8d7e-1a2b3c4d5e6f";

test("runtime credit commands reject allowances that reset or broaden a ceiling", () => {
  const install = {
    operation: "install" as const,
    merchantId,
    ceilingMicroUsd: 1000,
    nonTokenReserveMicroUsd: 100,
    maxCalls: 3,
    reason: "Synthetic pilot ceiling",
  };
  expect(runtimeCreditCommandSchema.safeParse(install).success).toBe(true);
  expect(
    runtimeCreditCommandSchema.safeParse({ ...install, nonTokenReserveMicroUsd: 1000 }).success,
  ).toBe(false);
  expect(runtimeCreditCommandSchema.safeParse({ ...install, ceilingMicroUsd: 0 }).success).toBe(
    false,
  );
  expect(runtimeCreditCommandSchema.safeParse({ ...install, password: "secret" }).success).toBe(
    false,
  );
  expect(
    runtimeCreditCommandSchema.safeParse({
      operation: "raise-call-allowance",
      merchantId,
      expectedMaxCalls: 3,
      maxCalls: 3,
      reason: "not an increase",
    }).success,
  ).toBe(false);
  expect(
    runtimeCreditCommandSchema.safeParse({
      operation: "raise-call-allowance",
      merchantId,
      expectedMaxCalls: 3,
      maxCalls: 4,
      reason: "Synthetic call allowance",
      ceilingMicroUsd: 5000,
    }).success,
  ).toBe(false);
  expect(runtimeCreditCommandSchema.safeParse({ operation: "snapshot", merchantId }).success).toBe(
    true,
  );
  expect(runtimeCreditCommandSchema.safeParse({ operation: "settle", merchantId }).success).toBe(
    false,
  );
});
