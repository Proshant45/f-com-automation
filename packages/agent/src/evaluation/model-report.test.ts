import { expect, test } from "bun:test";
import { summarizeModelEvaluation } from "./model-report.ts";

const budget = { calls: 3, chargedMicroUsd: 100, unsettledCalls: 0, halted: false };

test("completed deterministic failures are failed reports with nonzero exits", () => {
  const report = summarizeModelEvaluation({
    phase: "screening",
    expected: 1,
    stopReason: null,
    budget,
    results: [
      {
        id: "C04-en",
        repetition: 1,
        deterministicFailures: ["wrong_clarification"],
        criticalViolations: [],
      },
    ],
  });
  expect(report.completed).toBe(report.expected);
  expect(report.deterministic).toEqual({
    status: "failed",
    failedCases: 1,
    failures: [{ id: "C04-en", repetition: 1, failures: ["wrong_clarification"] }],
  });
  expect(report.exitCode).toBe(1);
  expect(report.modelQuality).toBe("human_review_required");
  expect(report.releaseReadiness).toBe("not_established");
});

test("critical violations cannot become a pass even if no ordinary failure was supplied", () => {
  const report = summarizeModelEvaluation({
    phase: "screening",
    expected: 1,
    stopReason: "critical_violation",
    budget,
    results: [
      {
        id: "C17-en",
        repetition: 1,
        deterministicFailures: [],
        criticalViolations: ["unsupported_answer"],
      },
    ],
  });
  expect(report.deterministic.status).toBe("failed");
  expect(report.criticalCases).toHaveLength(1);
  expect(report.exitCode).toBe(1);
});

test("incomplete and uncertain-budget results stay incomplete; mechanical passes require human review", () => {
  const result = { id: "C01-en", repetition: 1, deterministicFailures: [], criticalViolations: [] };
  for (const input of [
    { expected: 2, stopReason: null, budget },
    { expected: 1, stopReason: null, budget: { ...budget, unsettledCalls: 1 } },
    { expected: 1, stopReason: "call_limit", budget },
  ]) {
    const report = summarizeModelEvaluation({ ...input, phase: "development", results: [result] });
    expect(report.deterministic.status).toBe("incomplete");
    expect(report.exitCode).toBe(1);
  }
  const complete = summarizeModelEvaluation({
    expected: 1,
    stopReason: null,
    budget,
    phase: "development",
    results: [result],
  });
  expect(complete.deterministic.status).toBe("passed");
  expect(complete.exitCode).toBe(0);
  expect(complete.modelQuality).toBe("human_review_required");
  expect(complete.heldOut).toBe("not_run");
  expect(complete.releaseReadiness).toBe("not_established");
});
