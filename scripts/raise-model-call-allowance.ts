import { Database } from "bun:sqlite";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import {
  callAllowanceRequestSchema,
  ExperimentLedger,
  experimentBudgetSchema,
  ModelBudgetError,
} from "@fcom/agent/providers";

// Explicit operator command. No credential discovery or model transport; only
// the total call allowance can change, with durable before/after audit records.
try {
  const input = callAllowanceRequestSchema.parse(JSON.parse(await Bun.stdin.text()));
  const root = await realpath(resolve(".local"));
  const path = await realpath(resolve(input.ledgerPath));
  if (!path.startsWith(`${root}/`)) throw new Error("Private ledger required");
  let budget: ReturnType<typeof experimentBudgetSchema.parse>;
  {
    using reader = new Database(path, { readonly: true });
    const row = reader
      .query<{ config: string }, []>("SELECT config FROM experiment WHERE singleton = 1")
      .get();
    if (!row) throw new Error("Existing experiment required");
    budget = experimentBudgetSchema.parse(JSON.parse(row.config));
  }
  if (budget.experimentId !== input.experimentId) throw new ModelBudgetError("config_changed");
  using ledger = new ExperimentLedger(path, budget);
  console.info(
    JSON.stringify(
      ledger.raiseCallAllowance({
        expectedMaxCalls: input.expectedMaxCalls,
        maxCalls: input.maxCalls,
        reason: input.reason,
      }),
    ),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      reason:
        error instanceof ModelBudgetError
          ? error.reason
          : "invalid_configuration_or_ledger_failure",
    }),
  );
  process.exitCode = 1;
}
