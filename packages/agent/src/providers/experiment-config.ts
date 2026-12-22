import { z } from "zod";
import { experimentBudgetSchema } from "./budget.ts";
import { metaSettingsSchema } from "./meta.ts";

export const modelExperimentConfigSchema = z
  .strictObject({
    budget: experimentBudgetSchema,
    settings: metaSettingsSchema,
    creditOnlyConfirmed: z.literal(true),
    availableCreditMicroUsd: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    phase: z.enum(["screening", "focused", "development"]),
    artifactDirectory: z.string().min(1),
    ledgerPath: z.string().min(1),
  })
  .refine(
    (config) => config.availableCreditMicroUsd >= config.budget.maxMicroUsd,
    "Experiment cap exceeds verified available Meta credit",
  );
