import { Database } from "bun:sqlite";
import { ExperimentLedger, experimentBudgetSchema, ModelBudgetError } from "@fcom/agent/providers";

export function openExistingMessengerTestLedger(path: string, input: unknown) {
  const expected = experimentBudgetSchema.parse(input);
  // ExperimentLedger normally initializes a new experiment. Inspect read-only
  // first so an existing empty file cannot silently create fresh accounting.
  const existing = new Database(path, { readonly: true, strict: true });
  try {
    const row = existing
      .query<{ config: string }, []>("select config from experiment where singleton=1")
      .get();
    if (!row) throw new ModelBudgetError("config_changed");
    const stored = experimentBudgetSchema.parse(JSON.parse(row.config));
    if (JSON.stringify(stored) !== JSON.stringify(expected))
      throw new ModelBudgetError("config_changed");
    const attempts = existing
      .query<{ calls: number }, []>("select count(*) calls from attempts")
      .get();
    if (!attempts || !Number.isSafeInteger(attempts.calls) || attempts.calls < 0)
      throw new ModelBudgetError("config_changed");
  } finally {
    existing.close();
  }
  return new ExperimentLedger(path, expected);
}
