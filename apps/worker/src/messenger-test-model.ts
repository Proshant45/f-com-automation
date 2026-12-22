import { ModelBudgetError } from "@fcom/agent/providers";
import type { ResponseModel } from "@fcom/agent/response";

// The shared experiment ledger remains authoritative for money and reservations.
// This additional test-only ceiling is fixed in the private config across restarts.
export function boundMessengerTestModel(
  model: ResponseModel,
  ledger: { snapshot(): { calls: number; halted: boolean } },
  config: { baselineCalls: number; maxCalls: number; expiresAt: string },
  now = Date.now,
): ResponseModel {
  if (
    !Number.isSafeInteger(config.baselineCalls) ||
    config.baselineCalls < 0 ||
    !Number.isSafeInteger(config.maxCalls) ||
    config.maxCalls < 1 ||
    config.maxCalls > 12 ||
    !Number.isFinite(Date.parse(config.expiresAt))
  )
    throw new ModelBudgetError("config_changed");
  return {
    complete(input, options) {
      const status = ledger.snapshot();
      if (status.halted) throw new ModelBudgetError("halted");
      if (status.calls < config.baselineCalls) throw new ModelBudgetError("config_changed");
      if (
        options.signal.aborted ||
        now() >= Date.parse(config.expiresAt) ||
        status.calls >= config.baselineCalls + config.maxCalls
      )
        throw new ModelBudgetError("exhausted");
      return model.complete(input, options);
    },
  };
}
