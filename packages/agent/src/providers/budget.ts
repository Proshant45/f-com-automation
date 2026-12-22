import { Database } from "bun:sqlite";
import { z } from "zod";
import { ModelExecutionError } from "../response/contracts.ts";

const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const experimentBudgetSchema = z.strictObject({
  experimentId: z.string().min(1).max(200),
  maxMicroUsd: safeInteger.min(1).max(5_000_000),
  nonTokenReserveMicroUsd: safeInteger,
  maxCalls: safeInteger.min(1).max(1200),
  candidateMaxCalls: safeInteger.min(1).max(600),
});
export type ExperimentBudget = z.infer<typeof experimentBudgetSchema>;
const callAllowanceChangeSchema = z.strictObject({
  expectedMaxCalls: experimentBudgetSchema.shape.maxCalls,
  maxCalls: experimentBudgetSchema.shape.maxCalls,
  reason: z.string().trim().min(1).max(500),
});
export const callAllowanceRequestSchema = callAllowanceChangeSchema.extend({
  ledgerPath: z.string().min(1),
  experimentId: experimentBudgetSchema.shape.experimentId,
});
export class ModelBudgetError extends ModelExecutionError {
  constructor(readonly reason: "exhausted" | "config_changed" | "invalid_usage" | "halted") {
    super(
      reason === "exhausted" || reason === "halted" ? "budget_exhausted" : "model_unavailable",
      `Model budget ${reason}`,
    );
  }
}

// This ledger is for operator-run synthetic experiments, not the commerce ledger
// or production conversation control. Unsettled reservations survive restarts.
export class ExperimentLedger implements Disposable {
  private db: Database;
  private config: ExperimentBudget;
  constructor(path: string, input: unknown) {
    this.config = experimentBudgetSchema.parse(input);
    if (this.config.nonTokenReserveMicroUsd >= this.config.maxMicroUsd)
      throw new ModelBudgetError("exhausted");
    this.db = new Database(path, { create: true, strict: true });
    try {
      this.db.run("PRAGMA busy_timeout = 5000");
      this.db.run("PRAGMA synchronous = FULL");
      this.db.run(`CREATE TABLE IF NOT EXISTS experiment (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), config TEXT NOT NULL,
        halted INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS attempts (
          id TEXT PRIMARY KEY, candidate TEXT NOT NULL, config TEXT NOT NULL,
          reserved INTEGER NOT NULL CHECK (reserved > 0), charged INTEGER NOT NULL CHECK (charged >= 0),
          settled INTEGER NOT NULL DEFAULT 0);`);
      this.db
        .transaction(() => {
          const encoded = JSON.stringify(this.config);
          this.db.run("INSERT OR IGNORE INTO experiment(singleton, config) VALUES (1, ?)", [
            encoded,
          ]);
          const row = this.db
            .query<{ config: string }, []>("SELECT config FROM experiment WHERE singleton = 1")
            .get();
          if (row?.config !== encoded) throw new ModelBudgetError("config_changed");
        })
        .immediate();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  // Call allowance is an operator decision, independent of the immutable cost
  // ceiling. Compare the full stored configuration under the reservation lock so
  // stale processes cannot amend or admit work against an obsolete budget.
  raiseCallAllowance(input: unknown) {
    const amendment = callAllowanceChangeSchema.parse(input);
    if (
      amendment.expectedMaxCalls !== this.config.maxCalls ||
      amendment.maxCalls <= this.config.maxCalls
    )
      throw new ModelBudgetError("config_changed");
    const next = { ...this.config, maxCalls: amendment.maxCalls };
    this.db
      .transaction(() => {
        this.checkConfiguration();
        if (this.snapshot().halted) throw new ModelBudgetError("halted");
        this.db.run(`CREATE TABLE IF NOT EXISTS call_allowance_changes (
        id INTEGER PRIMARY KEY, changed_at INTEGER NOT NULL,
        previous_config TEXT NOT NULL, next_config TEXT NOT NULL, reason TEXT NOT NULL)`);
        this.db.run(
          "INSERT INTO call_allowance_changes(changed_at, previous_config, next_config, reason) VALUES (?, ?, ?, ?)",
          [Date.now(), JSON.stringify(this.config), JSON.stringify(next), amendment.reason],
        );
        this.db.run("UPDATE experiment SET config = ? WHERE singleton = 1", [JSON.stringify(next)]);
      })
      .immediate();
    this.config = next;
    return {
      previousMaxCalls: amendment.expectedMaxCalls,
      maxCalls: next.maxCalls,
      budget: this.snapshot(),
    };
  }

  private checkConfiguration() {
    const row = this.db
      .query<{ config: string }, []>("SELECT config FROM experiment WHERE singleton = 1")
      .get();
    if (row?.config !== JSON.stringify(this.config)) throw new ModelBudgetError("config_changed");
  }

  reserve(candidate: string, configFingerprint: string, maximumMicroUsd: number) {
    z.string().min(1).max(200).parse(candidate);
    z.string().min(1).max(200).parse(configFingerprint);
    safeInteger.min(1).parse(maximumMicroUsd);
    return this.db
      .transaction(() => {
        this.checkConfiguration();
        const status = this.snapshot();
        if (status.halted) throw new ModelBudgetError("halted");
        const candidateRow = this.db
          .query<{ count: number; config: string | null }, [string]>(
            "SELECT count(*) AS count, min(config) AS config FROM attempts WHERE candidate = ?",
          )
          .get(candidate);
        if (candidateRow?.config && candidateRow.config !== configFingerprint)
          throw new ModelBudgetError("config_changed");
        if (
          status.calls >= this.config.maxCalls ||
          (candidateRow?.count ?? 0) >= this.config.candidateMaxCalls ||
          status.chargedMicroUsd + maximumMicroUsd + this.config.nonTokenReserveMicroUsd >
            this.config.maxMicroUsd
        ) {
          throw new ModelBudgetError("exhausted");
        }
        const id = crypto.randomUUID();
        this.db.run(
          "INSERT INTO attempts(id, candidate, config, reserved, charged) VALUES (?, ?, ?, ?, ?)",
          [id, candidate, configFingerprint, maximumMicroUsd, maximumMicroUsd],
        );
        return id;
      })
      .immediate();
  }

  settle(id: string, actualMicroUsd: number) {
    safeInteger.parse(actualMicroUsd);
    const valid = this.db
      .transaction(() => {
        const attempt = this.db
          .query<{ reserved: number; settled: number }, [string]>(
            "SELECT reserved, settled FROM attempts WHERE id = ?",
          )
          .get(id);
        if (!attempt || attempt.settled || actualMicroUsd > attempt.reserved) {
          this.db.run("UPDATE experiment SET halted = 1 WHERE singleton = 1");
          return false;
        }
        this.db.run("UPDATE attempts SET charged = ?, settled = 1 WHERE id = ?", [
          actualMicroUsd,
          id,
        ]);
        return true;
      })
      .immediate();
    if (!valid) throw new ModelBudgetError("invalid_usage");
  }

  halt() {
    this.db.run("UPDATE experiment SET halted = 1 WHERE singleton = 1");
  }
  countCandidateCalls(candidate: string) {
    z.string().min(1).max(200).parse(candidate);
    return (
      this.db
        .query<{ calls: number }, [string]>(
          "SELECT count(*) AS calls FROM attempts WHERE candidate = ?",
        )
        .get(candidate)?.calls ?? 0
    );
  }
  snapshot() {
    const row = this.db
      .query<{ calls: number; charged: number; unsettled: number }, []>(
        "SELECT count(*) AS calls, coalesce(sum(charged), 0) AS charged, coalesce(sum(1 - settled), 0) AS unsettled FROM attempts",
      )
      .get();
    const status = this.db
      .query<{ halted: number }, []>("SELECT halted FROM experiment WHERE singleton = 1")
      .get();
    return {
      calls: row?.calls ?? 0,
      chargedMicroUsd: row?.charged ?? 0,
      unsettledCalls: row?.unsettled ?? 0,
      halted: status?.halted === 1,
    };
  }
  [Symbol.dispose]() {
    this.db.close();
  }
}
