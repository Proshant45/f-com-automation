import type { createDatabase } from "@fcom/db";
import { memberships, merchants } from "@fcom/db/schema";
import { and, eq } from "drizzle-orm";

export function createMerchantAccess(db: ReturnType<typeof createDatabase>["db"]) {
  const fields = { id: merchants.id, name: merchants.name, role: memberships.role };
  return {
    async listForUser(userId: string) {
      return db
        .select(fields)
        .from(memberships)
        .innerJoin(merchants, eq(merchants.id, memberships.merchantId))
        .where(eq(memberships.userId, userId))
        .orderBy(merchants.name, merchants.id);
    },
    async findForUser(userId: string, merchantId: string) {
      const [access] = await db
        .select(fields)
        .from(memberships)
        .innerJoin(merchants, eq(merchants.id, memberships.merchantId))
        .where(and(eq(memberships.userId, userId), eq(memberships.merchantId, merchantId)));
      return access ?? null;
    },
  };
}
