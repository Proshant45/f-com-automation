import type { createDatabase } from "@fcom/db";
import { account, memberships, merchants, user } from "@fcom/db/schema";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";

const credentials = {
  name: z.string().trim().min(1).max(100),
  email: z.email().transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(128),
};
const provisionSchema = z.union([
  z.strictObject({ ...credentials, merchantName: z.string().trim().min(1).max(100) }),
  z.strictObject({ ...credentials, merchantId: z.uuid() }),
]);

/** Operator-only provisioning; never mount this function on a public route. */
export async function provisionStaff(db: ReturnType<typeof createDatabase>["db"], input: unknown) {
  const parsed = provisionSchema.safeParse(input);
  if (!parsed.success)
    throw new Error(
      "Invalid staff input: provide name, email, a 12–128 character password, and exactly one of merchantName or merchantId.",
    );
  const data = parsed.data;
  const password = await hashPassword(data.password);
  return db.transaction(async (tx) => {
    const userId = crypto.randomUUID();
    const merchantId = "merchantId" in data ? data.merchantId : crypto.randomUUID();
    if ("merchantName" in data) {
      await tx.insert(merchants).values({ id: merchantId, name: data.merchantName });
    }
    await tx.insert(user).values({ id: userId, name: data.name, email: data.email });
    await tx.insert(account).values({
      id: crypto.randomUUID(),
      userId,
      accountId: userId,
      providerId: "credential",
      password,
    });
    await tx
      .insert(memberships)
      .values({ userId, merchantId, role: "merchantName" in data ? "owner" : "staff" });
    return { userId, merchantId };
  });
}
