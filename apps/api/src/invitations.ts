import { createHash, randomBytes } from "node:crypto";
import type { createDatabase } from "@fcom/db";
import {
  account,
  invitationAcceptRates,
  memberships,
  merchants,
  staffInvitations,
  user,
} from "@fcom/db/schema";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const staffInvitationLifetimeMs = 72 * 60 * 60 * 1000;
const acceptLimit = 5;
const acceptWindowMs = 60_000;

const emailSchema = z
  .email()
  .max(254)
  .transform((email) => email.toLowerCase());
const createSchema = z.strictObject({ email: emailSchema });
const acceptSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(128),
});
const clientKeySchema = z.string().min(1).max(128);

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function conflictConstraint(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if ("code" in current && current.code === "23505" && "constraint" in current)
      return typeof current.constraint === "string" ? current.constraint : undefined;
    current = current.cause;
  }
  return undefined;
}

async function lockMerchant(tx: Transaction, merchantId: string) {
  const [merchant] = await tx
    .select({ id: merchants.id })
    .from(merchants)
    .where(eq(merchants.id, merchantId))
    .for("update");
  return merchant !== undefined;
}

async function lockOwnedMerchant(tx: Transaction, merchantId: string, actorId: string) {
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

async function consumeAcceptAttempt(tx: Transaction, key: string, now: Date) {
  await tx
    .insert(invitationAcceptRates)
    .values({ key, count: 0, windowStartedAt: now })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(invitationAcceptRates)
    .where(eq(invitationAcceptRates.key, key))
    .for("update");
  if (!row) throw new Error("Invitation accept rate was not saved");
  if (now.getTime() - row.windowStartedAt.getTime() >= acceptWindowMs) {
    await tx
      .update(invitationAcceptRates)
      .set({ count: 1, windowStartedAt: now })
      .where(eq(invitationAcceptRates.key, key));
    return true;
  }
  if (row.count >= acceptLimit) return false;
  await tx
    .update(invitationAcceptRates)
    .set({ count: row.count + 1 })
    .where(eq(invitationAcceptRates.key, key));
  return true;
}

export function createInvitations(
  db: Database,
  options: { now?: () => Date; lifetimeMs?: number } = {},
) {
  const now = options.now ?? (() => new Date());
  const lifetimeMs = options.lifetimeMs ?? staffInvitationLifetimeMs;
  return {
    async create(merchantId: string, actorId: string, input: unknown) {
      const parsed = createSchema.safeParse(input);
      if (!parsed.success) return { status: "invalid" as const };
      return db.transaction(async (tx) => {
        if (!(await lockOwnedMerchant(tx, merchantId, actorId)))
          return { status: "unavailable" as const };
        const [existingUser] = await tx
          .select({ id: user.id })
          .from(user)
          .where(eq(user.email, parsed.data.email));
        if (existingUser) {
          const [membership] = await tx
            .select({ userId: memberships.userId })
            .from(memberships)
            .where(
              and(eq(memberships.merchantId, merchantId), eq(memberships.userId, existingUser.id)),
            );
          if (membership) return { status: "already_member" as const };
        }
        const [pending] = await tx
          .select()
          .from(staffInvitations)
          .where(
            and(
              eq(staffInvitations.merchantId, merchantId),
              eq(staffInvitations.email, parsed.data.email),
              isNull(staffInvitations.acceptedAt),
              isNull(staffInvitations.revokedAt),
            ),
          )
          .for("update");
        const current = now();
        if (pending && pending.expiresAt > current) return { status: "already_pending" as const };
        if (pending) {
          await tx
            .update(staffInvitations)
            .set({ revokedAt: current })
            .where(eq(staffInvitations.id, pending.id));
        }
        // Accept locks this merchant before it inserts a membership, so this
        // read cannot race a commit that lands while the lock is held.
        const [memberNow] = await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .innerJoin(user, eq(user.id, memberships.userId))
          .where(and(eq(memberships.merchantId, merchantId), eq(user.email, parsed.data.email)));
        if (memberNow) return { status: "already_member" as const };
        const token = randomBytes(32).toString("base64url");
        const expiresAt = new Date(current.getTime() + lifetimeMs);
        const [created] = await tx
          .insert(staffInvitations)
          .values({
            merchantId,
            email: parsed.data.email,
            tokenHash: tokenHash(token),
            createdBy: actorId,
            expiresAt,
          })
          .onConflictDoNothing()
          .returning({
            id: staffInvitations.id,
            email: staffInvitations.email,
            expiresAt: staffInvitations.expiresAt,
            createdAt: staffInvitations.createdAt,
          });
        if (!created) return { status: "already_pending" as const };
        return {
          status: "created" as const,
          invitationId: created.id,
          email: created.email,
          expiresAt: created.expiresAt.toISOString(),
          createdAt: created.createdAt.toISOString(),
          token,
        };
      });
    },
    async list(merchantId: string, actorId: string, cursor?: string) {
      return db.transaction(async (tx) => {
        if (!(await lockOwnedMerchant(tx, merchantId, actorId)))
          return { status: "unavailable" as const };
        const current = now();
        const rows = await tx
          .select({
            invitationId: staffInvitations.id,
            email: staffInvitations.email,
            expiresAt: staffInvitations.expiresAt,
            createdAt: staffInvitations.createdAt,
          })
          .from(staffInvitations)
          .where(
            and(
              eq(staffInvitations.merchantId, merchantId),
              isNull(staffInvitations.acceptedAt),
              isNull(staffInvitations.revokedAt),
              gt(staffInvitations.expiresAt, current),
              cursor ? gt(staffInvitations.id, cursor) : undefined,
            ),
          )
          .orderBy(asc(staffInvitations.id))
          .limit(51);
        const items = rows.slice(0, 50);
        return {
          status: "ok" as const,
          page: {
            items: items.map((item) => ({
              ...item,
              expiresAt: item.expiresAt.toISOString(),
              createdAt: item.createdAt.toISOString(),
            })),
            nextCursor: rows.length > 50 ? (items.at(-1)?.invitationId ?? null) : null,
          },
        };
      });
    },
    async revoke(merchantId: string, actorId: string, invitationId: string) {
      if (!z.uuid().safeParse(invitationId).success) return { status: "invalid" as const };
      return db.transaction(async (tx) => {
        if (!(await lockOwnedMerchant(tx, merchantId, actorId)))
          return { status: "unavailable" as const };
        const [invitation] = await tx
          .select({
            acceptedAt: staffInvitations.acceptedAt,
            revokedAt: staffInvitations.revokedAt,
          })
          .from(staffInvitations)
          .where(
            and(eq(staffInvitations.id, invitationId), eq(staffInvitations.merchantId, merchantId)),
          )
          .for("update");
        if (!invitation) return { status: "unavailable" as const };
        if (invitation.acceptedAt) return { status: "accepted" as const };
        if (!invitation.revokedAt) {
          await tx
            .update(staffInvitations)
            .set({ revokedAt: now() })
            .where(eq(staffInvitations.id, invitationId));
        }
        return { status: "revoked" as const };
      });
    },
    async accept(input: unknown, clientKey: string) {
      const parsed = acceptSchema.safeParse(input);
      const key = clientKeySchema.safeParse(clientKey);
      if (!parsed.success || !key.success) return { status: "invalid" as const };
      const hash = tokenHash(parsed.data.token);
      const [preview] = await db
        .select({ merchantId: staffInvitations.merchantId })
        .from(staffInvitations)
        .where(eq(staffInvitations.tokenHash, hash));
      try {
        return await db.transaction(async (tx) => {
          // Count the attempt before revealing whether the token exists.
          // Lock the merchant before the invitation so create, which already
          // holds the merchant, cannot wait on this invitation forever.
          if (!(await consumeAcceptAttempt(tx, key.data, now())))
            return { status: "rate_limited" as const };
          if (preview) await lockMerchant(tx, preview.merchantId);
          const [invitation] = await tx
            .select()
            .from(staffInvitations)
            .where(eq(staffInvitations.tokenHash, hash))
            .for("update");
          const current = now();
          if (
            !invitation ||
            invitation.revokedAt ||
            invitation.acceptedAt ||
            invitation.expiresAt <= current
          )
            return { status: "unavailable" as const };
          const [existing] = await tx
            .select({ id: user.id })
            .from(user)
            .where(eq(user.email, invitation.email));
          if (existing) {
            const [credential] = await tx
              .select({ password: account.password })
              .from(account)
              .where(and(eq(account.userId, existing.id), eq(account.providerId, "credential")));
            if (
              !credential?.password ||
              !(await verifyPassword({ hash: credential.password, password: parsed.data.password }))
            )
              return { status: "password_mismatch" as const };
            const [membership] = await tx
              .select({ userId: memberships.userId })
              .from(memberships)
              .where(
                and(
                  eq(memberships.merchantId, invitation.merchantId),
                  eq(memberships.userId, existing.id),
                ),
              );
            if (!membership) {
              await tx.insert(memberships).values({
                merchantId: invitation.merchantId,
                userId: existing.id,
                role: "staff",
              });
            }
            await tx
              .update(staffInvitations)
              .set({ acceptedAt: current, acceptedUserId: existing.id })
              .where(eq(staffInvitations.id, invitation.id));
            return { status: "accepted" as const };
          }
          const userId = crypto.randomUUID();
          await tx.insert(user).values({
            id: userId,
            name: parsed.data.name,
            email: invitation.email,
          });
          await tx.insert(account).values({
            id: crypto.randomUUID(),
            accountId: userId,
            providerId: "credential",
            userId,
            password: await hashPassword(parsed.data.password),
          });
          await tx.insert(memberships).values({
            merchantId: invitation.merchantId,
            userId,
            role: "staff",
          });
          await tx
            .update(staffInvitations)
            .set({ acceptedAt: current, acceptedUserId: userId })
            .where(eq(staffInvitations.id, invitation.id));
          return { status: "accepted" as const };
        });
      } catch (error) {
        // A concurrent account insert rolled the invitation back to pending.
        if (conflictConstraint(error) === "auth_user_email_unique")
          return { status: "retry" as const };
        throw error;
      }
    },
  };
}
