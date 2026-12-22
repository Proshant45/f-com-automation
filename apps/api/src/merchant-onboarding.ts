import { merchantCreationSchema } from "@fcom/contracts";
import type { createDatabase } from "@fcom/db";
import {
  memberships,
  merchantCreationRates,
  merchantCreationRequests,
  merchants,
  user,
} from "@fcom/db/schema";
import { and, eq } from "drizzle-orm";

export function createMerchantOnboarding(
  db: ReturnType<typeof createDatabase>["db"],
  now: () => Date = () => new Date(),
) {
  return {
    async create(actorId: string, input: unknown) {
      const parsed = merchantCreationSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid" as const };
      const request = parsed.data;
      return db.transaction(async (tx) => {
        // This lock serializes creation and rate admission for one account.
        // Read verification from PostgreSQL, never a client field or cached role.
        const [actor] = await tx
          .select({ verified: user.emailVerified })
          .from(user)
          .where(eq(user.id, actorId))
          .for("update");
        if (!actor) return { status: "unavailable" as const };
        if (!actor.verified) return { status: "verification_required" as const };
        const [receipt] = await tx
          .select()
          .from(merchantCreationRequests)
          .where(
            and(
              eq(merchantCreationRequests.userId, actorId),
              eq(merchantCreationRequests.actionId, request.actionId),
            ),
          );
        if (receipt) {
          if (receipt.merchantName !== request.name) return { status: "conflict" as const };
          const [owned] = await tx
            .select({ id: merchants.id, name: merchants.name, role: memberships.role })
            .from(merchants)
            .innerJoin(
              memberships,
              and(
                eq(memberships.merchantId, merchants.id),
                eq(memberships.userId, actorId),
                eq(memberships.role, "owner"),
              ),
            )
            .where(eq(merchants.id, receipt.merchantId));
          if (!owned) return { status: "unavailable" as const };
          return { status: "created" as const, merchant: owned, replay: true };
        }
        const current = now();
        const [rate] = await tx
          .select()
          .from(merchantCreationRates)
          .where(eq(merchantCreationRates.userId, actorId))
          .for("update");
        const freshWindow = !rate || current.getTime() - rate.windowStartedAt.getTime() >= 60_000;
        if (rate && !freshWindow && rate.count >= 5) return { status: "rate_limited" as const };
        await tx
          .insert(merchantCreationRates)
          .values({
            userId: actorId,
            count: freshWindow ? 1 : (rate?.count ?? 0) + 1,
            windowStartedAt: freshWindow ? current : rate.windowStartedAt,
          })
          .onConflictDoUpdate({
            target: merchantCreationRates.userId,
            set: {
              count: freshWindow ? 1 : (rate?.count ?? 0) + 1,
              windowStartedAt: freshWindow ? current : rate.windowStartedAt,
            },
          });
        const [merchant] = await tx
          .insert(merchants)
          .values({ name: request.name })
          .returning({ id: merchants.id, name: merchants.name });
        if (!merchant) throw new Error("Merchant creation was not saved");
        await tx
          .insert(memberships)
          .values({ merchantId: merchant.id, userId: actorId, role: "owner" });
        await tx.insert(merchantCreationRequests).values({
          userId: actorId,
          actionId: request.actionId,
          merchantId: merchant.id,
          merchantName: request.name,
        });
        return {
          status: "created" as const,
          merchant: { ...merchant, role: "owner" as const },
          replay: false,
        };
      });
    },
  };
}
