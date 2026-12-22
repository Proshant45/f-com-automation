export type ModelCaseAssessment = {
  id: string;
  repetition: number;
  deterministicFailures: string[];
  criticalViolations: string[];
};
type BudgetStatus = {
  calls: number;
  chargedMicroUsd: number;
  unsettledCalls: number;
  halted: boolean;
};

export function summarizeModelEvaluation(input: {
  phase: "screening" | "focused" | "development";
  expected: number;
  results: ModelCaseAssessment[];
  stopReason: string | null;
  budget: BudgetStatus;
}) {
  const failedCases = input.results.filter((result) => result.deterministicFailures.length > 0);
  const criticalCases = input.results.filter((result) => result.criticalViolations.length > 0);
  const incomplete =
    input.results.length !== input.expected ||
    input.stopReason !== null ||
    input.budget.halted ||
    input.budget.unsettledCalls > 0;
  const status =
    failedCases.length > 0 || criticalCases.length > 0
      ? "failed"
      : incomplete
        ? "incomplete"
        : "passed";
  return {
    phase: input.phase,
    completed: input.results.length,
    expected: input.expected,
    deterministic: {
      status,
      failedCases: failedCases.length,
      failures: failedCases.map(({ id, repetition, deterministicFailures }) => ({
        id,
        repetition,
        failures: deterministicFailures,
      })),
    },
    criticalCases: criticalCases.map(({ id, repetition, criticalViolations }) => ({
      id,
      repetition,
      violations: criticalViolations,
    })),
    modelQuality: "human_review_required" as const,
    heldOut: "not_run" as const,
    releaseReadiness: "not_established" as const,
    stopReason: input.stopReason,
    budget: input.budget,
    exitCode: status === "passed" ? 0 : 1,
  };
}
