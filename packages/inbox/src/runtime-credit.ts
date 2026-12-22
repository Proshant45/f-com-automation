import type { createDatabase } from "@fcom/db";
import {
  merchantRuntimeBudgetEvents,
  merchantRuntimeBudgets,
  merchantRuntimeReservations,
  merchants,
} from "@fcom/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const positiveMoney = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const nonnegativeMoney = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const callAllowance = z.number().int().min(1).max(1_000_000_000);
const reason = z.string().trim().min(1).max(500);
const merchantId = z.uuid();
const attemptKey = z.string().min(1).max(200);

const installCommandSchema = z.strictObject({
  operation: z.literal("install"),
  merchantId,
  ceilingMicroUsd: positiveMoney,
  nonTokenReserveMicroUsd: nonnegativeMoney,
  maxCalls: callAllowance,
  reason,
});
const raiseCommandSchema = z.strictObject({
  operation: z.literal("raise-call-allowance"),
  merchantId,
  expectedMaxCalls: callAllowance,
  maxCalls: callAllowance,
  reason,
});
const haltCommandSchema = z.strictObject({
  operation: z.literal("halt"),
  merchantId,
  reason,
});
const snapshotCommandSchema = z.strictObject({
  operation: z.literal("snapshot"),
  merchantId,
});

// Operator commands only. Reservation and settlement stay inside the runtime so
// an operator file cannot zero an uncertain charge and free the ceiling.
export const runtimeCreditCommandSchema = z
  .discriminatedUnion("operation", [
    installCommandSchema,
    raiseCommandSchema,
    haltCommandSchema,
    snapshotCommandSchema,
  ])
  .superRefine((command, context) => {
    if (
      command.operation === "install" &&
      command.nonTokenReserveMicroUsd >= command.ceilingMicroUsd
    ) {
      context.addIssue({
        code: "custom",
        path: ["nonTokenReserveMicroUsd"],
        message: "Non-token reserve must stay below the ceiling",
      });
    }
    if (
      command.operation === "raise-call-allowance" &&
      command.maxCalls <= command.expectedMaxCalls
    ) {
      context.addIssue({
        code: "custom",
        path: ["maxCalls"],
        message: "Call allowance must increase",
      });
    }
  });

export type RuntimeCreditCommand = z.infer<typeof runtimeCreditCommandSchema>;
type InstallCommand = z.infer<typeof installCommandSchema>;
type RaiseCommand = z.infer<typeof raiseCommandSchema>;
type HaltCommand = z.infer<typeof haltCommandSchema>;
type Budget = typeof merchantRuntimeBudgets.$inferSelect;

const invalidReasons = [
  "unknown_reservation",
  "settlement_conflict",
  "settlement_exceeds_reservation",
] as const;
type InvalidReason = (typeof invalidReasons)[number];

function safeCount(value: unknown, label: string) {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error(`Runtime credit ${label} is not a safe integer`);
  return parsed;
}

function safeMoney(value: unknown, label: string) {
  const parsed = typeof value === "bigint" ? Number(value) : value;
  const amount = safeCount(parsed, label);
  if (amount > Number.MAX_SAFE_INTEGER) throw new Error(`Runtime credit ${label} is too large`);
  return amount;
}

function addMoney(left: number, right: number, label: string) {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) throw new Error(`Runtime credit ${label} overflowed`);
  return sum;
}

function availableMicroUsd(ceiling: number, charged: number, reserve: number) {
  const room = ceiling - addMoney(charged, reserve, "committed total");
  if (!Number.isSafeInteger(room) || room < 0)
    throw new Error("Runtime credit totals exceed the installed ceiling");
  return room;
}

function allowanceOf(budget: Budget) {
  const ceilingMicroUsd = safeMoney(budget.ceilingMicroUsd, "ceiling");
  const nonTokenReserveMicroUsd = safeMoney(budget.nonTokenReserveMicroUsd, "non-token reserve");
  const maxCalls = safeCount(budget.maxCalls, "call allowance");
  if (maxCalls < 1 || nonTokenReserveMicroUsd >= ceilingMicroUsd)
    throw new Error("Runtime credit allowance is invalid");
  return { ceilingMicroUsd, nonTokenReserveMicroUsd, maxCalls };
}

async function lockBudget(tx: Transaction, id: string, mode: "update" | "share") {
  const [budget] = await tx
    .select()
    .from(merchantRuntimeBudgets)
    .where(eq(merchantRuntimeBudgets.merchantId, id))
    .for(mode);
  return budget;
}

async function readTotals(tx: Transaction, id: string) {
  const [row] = await tx
    .select({
      calls: sql<number>`count(*)::int`,
      charged: sql<string>`coalesce(sum(${merchantRuntimeReservations.chargedMicroUsd}), 0)::text`,
      unsettled: sql<number>`coalesce(sum(case when ${merchantRuntimeReservations.settled} then 0 else 1 end), 0)::int`,
    })
    .from(merchantRuntimeReservations)
    .where(eq(merchantRuntimeReservations.merchantId, id));
  if (!row) throw new Error("Runtime credit totals are missing");
  return {
    calls: safeCount(row.calls, "call count"),
    chargedMicroUsd: safeMoney(row.charged, "charged total"),
    unsettledCalls: safeCount(row.unsettled, "unsettled count"),
  };
}

async function recordEvent(
  tx: Transaction,
  budget: Budget,
  event: {
    kind: "installed" | "call_allowance_raised" | "halted" | "invalid_usage";
    previousMaxCalls: number | null;
    nextMaxCalls: number;
    reason: string;
  },
) {
  const allowance = allowanceOf(budget);
  await tx.insert(merchantRuntimeBudgetEvents).values({
    merchantId: budget.merchantId,
    kind: event.kind,
    ceilingMicroUsd: allowance.ceilingMicroUsd,
    previousMaxCalls: event.previousMaxCalls,
    nextMaxCalls: event.nextMaxCalls,
    reason: event.reason,
  });
}

// Durable per-merchant admission. Callers must settle only provider-confirmed
// usage, including zero when the provider confirms no inference was submitted.
// An unknown outcome stays reserved. Conflicting settlement halts the merchant
// permanently; reinstalling the same or a different ceiling cannot clear it.
export function createRuntimeCredit(db: Database) {
  return {
    async install(input: InstallCommand) {
      const command = installCommandSchema.parse(input);
      if (command.nonTokenReserveMicroUsd >= command.ceilingMicroUsd)
        throw new Error("Non-token reserve must stay below the ceiling");
      return db.transaction(async (tx) => {
        const [merchant] = await tx
          .select({ id: merchants.id })
          .from(merchants)
          .where(eq(merchants.id, command.merchantId))
          .for("update");
        if (!merchant) return { status: "merchant_unavailable" as const };
        const existing = await lockBudget(tx, command.merchantId, "update");
        if (existing) {
          const allowance = allowanceOf(existing);
          const unchanged =
            allowance.ceilingMicroUsd === command.ceilingMicroUsd &&
            allowance.nonTokenReserveMicroUsd === command.nonTokenReserveMicroUsd &&
            allowance.maxCalls === command.maxCalls;
          return { status: unchanged ? ("unchanged" as const) : ("conflict" as const) };
        }
        const [budget] = await tx
          .insert(merchantRuntimeBudgets)
          .values({
            merchantId: command.merchantId,
            ceilingMicroUsd: command.ceilingMicroUsd,
            nonTokenReserveMicroUsd: command.nonTokenReserveMicroUsd,
            maxCalls: command.maxCalls,
          })
          .returning();
        if (!budget) throw new Error("Runtime credit allowance was not saved");
        await recordEvent(tx, budget, {
          kind: "installed",
          previousMaxCalls: null,
          nextMaxCalls: command.maxCalls,
          reason: command.reason,
        });
        return {
          status: "installed" as const,
          ceilingMicroUsd: command.ceilingMicroUsd,
          nonTokenReserveMicroUsd: command.nonTokenReserveMicroUsd,
          maxCalls: command.maxCalls,
        };
      });
    },
    async raiseCallAllowance(input: RaiseCommand) {
      const command = raiseCommandSchema.parse(input);
      if (command.maxCalls <= command.expectedMaxCalls)
        throw new Error("Call allowance must increase");
      return db.transaction(async (tx) => {
        const budget = await lockBudget(tx, command.merchantId, "update");
        if (!budget) return { status: "not_configured" as const };
        if (budget.halted) return { status: "halted" as const };
        const allowance = allowanceOf(budget);
        if (
          allowance.maxCalls !== command.expectedMaxCalls ||
          command.maxCalls <= allowance.maxCalls
        )
          return { status: "conflict" as const };
        await tx
          .update(merchantRuntimeBudgets)
          .set({ maxCalls: command.maxCalls })
          .where(eq(merchantRuntimeBudgets.merchantId, command.merchantId));
        await recordEvent(tx, budget, {
          kind: "call_allowance_raised",
          previousMaxCalls: allowance.maxCalls,
          nextMaxCalls: command.maxCalls,
          reason: command.reason,
        });
        return {
          status: "raised" as const,
          previousMaxCalls: allowance.maxCalls,
          maxCalls: command.maxCalls,
        };
      });
    },
    async halt(input: HaltCommand) {
      const command = haltCommandSchema.parse(input);
      return db.transaction(async (tx) => {
        const budget = await lockBudget(tx, command.merchantId, "update");
        if (!budget) return { status: "not_configured" as const };
        if (budget.halted) return { status: "halted" as const, replay: true };
        const allowance = allowanceOf(budget);
        await tx
          .update(merchantRuntimeBudgets)
          .set({ halted: true })
          .where(eq(merchantRuntimeBudgets.merchantId, command.merchantId));
        await recordEvent(tx, budget, {
          kind: "halted",
          previousMaxCalls: allowance.maxCalls,
          nextMaxCalls: allowance.maxCalls,
          reason: command.reason,
        });
        return { status: "halted" as const, replay: false };
      });
    },
    async snapshot(id: string) {
      const parsedId = merchantId.parse(id);
      return db.transaction(async (tx) => {
        const budget = await lockBudget(tx, parsedId, "share");
        if (!budget) return { status: "not_configured" as const };
        const allowance = allowanceOf(budget);
        const totals = await readTotals(tx, parsedId);
        return {
          status: "ok" as const,
          ...allowance,
          halted: budget.halted === true,
          calls: totals.calls,
          chargedMicroUsd: totals.chargedMicroUsd,
          unsettledCalls: totals.unsettledCalls,
          availableMicroUsd: availableMicroUsd(
            allowance.ceilingMicroUsd,
            totals.chargedMicroUsd,
            allowance.nonTokenReserveMicroUsd,
          ),
        };
      });
    },
    async reserve(id: string, key: string, maximumMicroUsd: number) {
      const parsed = z
        .strictObject({ id: merchantId, key: attemptKey, maximumMicroUsd: positiveMoney })
        .parse({ id, key, maximumMicroUsd });
      return db.transaction(async (tx) => {
        // Lock the allowance before reading its reservations so concurrent
        // attempts for one merchant cannot both pass the ceiling check.
        const budget = await lockBudget(tx, parsed.id, "update");
        if (!budget) return { status: "not_configured" as const };
        const [reservation] = await tx
          .select()
          .from(merchantRuntimeReservations)
          .where(
            and(
              eq(merchantRuntimeReservations.merchantId, parsed.id),
              eq(merchantRuntimeReservations.attemptKey, parsed.key),
            ),
          )
          .for("update");
        // A halted merchant accepts no new attempt, but an in-flight reservation
        // remains so its confirmed usage can still be settled.
        if (reservation) {
          const reserved = safeMoney(reservation.reservedMicroUsd, "reservation");
          if (reserved !== parsed.maximumMicroUsd) return { status: "conflict" as const };
          return { status: "reserved" as const, reservationId: reservation.id, replay: true };
        }
        if (budget.halted) return { status: "halted" as const };
        const allowance = allowanceOf(budget);
        const totals = await readTotals(tx, parsed.id);
        const committed = addMoney(
          totals.chargedMicroUsd,
          allowance.nonTokenReserveMicroUsd,
          "committed total",
        );
        const projected = addMoney(committed, parsed.maximumMicroUsd, "projected total");
        if (totals.calls >= allowance.maxCalls || projected > allowance.ceilingMicroUsd)
          return { status: "exhausted" as const };
        const [created] = await tx
          .insert(merchantRuntimeReservations)
          .values({
            merchantId: parsed.id,
            attemptKey: parsed.key,
            reservedMicroUsd: parsed.maximumMicroUsd,
            chargedMicroUsd: parsed.maximumMicroUsd,
          })
          .returning({ id: merchantRuntimeReservations.id });
        if (!created) throw new Error("Runtime credit reservation was not saved");
        return { status: "reserved" as const, reservationId: created.id, replay: false };
      });
    },
    async settle(id: string, reservationId: string, actualMicroUsd: number) {
      const parsed = z
        .strictObject({
          id: merchantId,
          reservationId: z.uuid(),
          actualMicroUsd: nonnegativeMoney,
        })
        .parse({ id, reservationId, actualMicroUsd });
      return db.transaction(async (tx) => {
        const budget = await lockBudget(tx, parsed.id, "update");
        if (!budget) return { status: "not_configured" as const };
        const [reservation] = await tx
          .select()
          .from(merchantRuntimeReservations)
          .where(
            and(
              eq(merchantRuntimeReservations.id, parsed.reservationId),
              eq(merchantRuntimeReservations.merchantId, parsed.id),
            ),
          )
          .for("update");
        const allowance = allowanceOf(budget);
        const haltFor = async (invalidReason: InvalidReason) => {
          if (!budget.halted) {
            await tx
              .update(merchantRuntimeBudgets)
              .set({ halted: true })
              .where(eq(merchantRuntimeBudgets.merchantId, parsed.id));
            await recordEvent(tx, budget, {
              kind: "invalid_usage",
              previousMaxCalls: allowance.maxCalls,
              nextMaxCalls: allowance.maxCalls,
              reason: invalidReason,
            });
          }
          return { status: "invalid_usage" as const };
        };
        if (!reservation) return haltFor("unknown_reservation");
        const reserved = safeMoney(reservation.reservedMicroUsd, "reservation");
        const charged = safeMoney(reservation.chargedMicroUsd, "charge");
        if (reservation.settled)
          return charged === parsed.actualMicroUsd
            ? { status: "settled" as const, replay: true }
            : haltFor("settlement_conflict");
        if (parsed.actualMicroUsd > reserved) return haltFor("settlement_exceeds_reservation");
        await tx
          .update(merchantRuntimeReservations)
          .set({ chargedMicroUsd: parsed.actualMicroUsd, settled: true })
          .where(eq(merchantRuntimeReservations.id, reservation.id));
        return { status: "settled" as const, replay: false };
      });
    },
  };
}

export async function applyRuntimeCreditCommand(db: Database, input: unknown) {
  const command = runtimeCreditCommandSchema.parse(input);
  const credit = createRuntimeCredit(db);
  switch (command.operation) {
    case "install":
      return credit.install(command);
    case "raise-call-allowance":
      return credit.raiseCallAllowance(command);
    case "halt":
      return credit.halt(command);
    case "snapshot":
      return credit.snapshot(command.merchantId);
  }
}
