import type { createDatabase } from "@fcom/db";
import { memberships, merchants, user } from "@fcom/db/schema";
import { and, asc, eq, gt } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function lockOwnedMerchant(tx: Transaction, merchantId: string, actorId: string) {
  // All team mutations lock the merchant first, then recheck current ownership.
  // A session or a role cached in the browser cannot authorize administration.
  const [merchant] = await tx
    .select({ id: merchants.id })
    .from(merchants)
    .where(eq(merchants.id, merchantId))
    .for("update");
  if (!merchant) return false;
  const [owner] = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.merchantId, merchantId),
        eq(memberships.userId, actorId),
        eq(memberships.role, "owner"),
      ),
    );
  return owner !== undefined;
}

export function createTeamAdministration(db: Database) {
  return {
    async list(merchantId: string, actorId: string, cursor?: string) {
      return db.transaction(async (tx) => {
        if (!(await lockOwnedMerchant(tx, merchantId, actorId)))
          return { status: "unavailable" as const };
        const rows = await tx
          .select({
            userId: user.id,
            name: user.name,
            role: memberships.role,
            joinedAt: memberships.createdAt,
          })
          .from(memberships)
          .innerJoin(user, eq(user.id, memberships.userId))
          .where(
            and(
              eq(memberships.merchantId, merchantId),
              cursor === undefined ? undefined : gt(memberships.userId, cursor),
            ),
          )
          .orderBy(asc(memberships.userId))
          .limit(51);
        const items = rows.slice(0, 50);
        return {
          status: "ok" as const,
          page: {
            items: items.map((item) => ({ ...item, joinedAt: item.joinedAt.toISOString() })),
            nextCursor: rows.length > 50 ? (items.at(-1)?.userId ?? null) : null,
          },
        };
      });
    },
    async removeStaff(merchantId: string, actorId: string, targetId: string) {
      return db.transaction(async (tx) => {
        if (!(await lockOwnedMerchant(tx, merchantId, actorId)))
          return { status: "unavailable" as const };
        const [target] = await tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(and(eq(memberships.merchantId, merchantId), eq(memberships.userId, targetId)))
          .for("update");
        // Owner removal/transfer is a separate workflow. Never allow this endpoint
        // to remove the last owner, another owner or the acting owner themselves.
        if (target?.role === "owner") return { status: "owner_protected" as const };
        await tx
          .delete(memberships)
          .where(
            and(
              eq(memberships.merchantId, merchantId),
              eq(memberships.userId, targetId),
              eq(memberships.role, "staff"),
            ),
          );
        // Removing only this membership preserves the account, other merchants,
        // conversation history and assignments. Existing request/send gates read
        // membership again; an already-started provider request cannot be recalled.
        return { status: "removed" as const };
      });
    },
  };
}
