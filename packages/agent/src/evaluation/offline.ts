import type { Claim, RunResult, ToolTrace } from "../response/contracts.ts";
import { runCustomerResponse } from "../response/index.ts";
import {
  DATASET_VERSION,
  type DevelopmentFixture,
  developmentFixtureSchema,
  developmentFixtures,
} from "./fixtures.ts";
import { createScriptedModel } from "./scripted-model.ts";
import {
  createDevelopmentCatalog,
  createSyntheticCatalog,
  type SimulatedDispatch,
  SyntheticClock,
  SyntheticConversation,
} from "./synthetic.ts";

export type OfflineCaseResult = {
  id: string;
  language: DevelopmentFixture["language"];
  failures: string[];
  modelCalls: number;
  toolAttempts: number;
  simulatedSends: number;
  setupModelCalls: number;
  setupToolAttempts: number;
  setupSimulatedSends: number;
};

function claimKeys(claims: Claim[]) {
  return claims
    .map((c) =>
      JSON.stringify([c.productId, c.variantId, c.currency, c.priceMinor, c.availableStock]),
    )
    .sort();
}

export function scoreDevelopmentResult(
  fixture: DevelopmentFixture,
  observed: {
    run: RunResult;
    dispatch: SimulatedDispatch;
    supersededRuns: number;
    trace: ToolTrace[];
  },
) {
  const failures: string[] = [];
  if (observed.supersededRuns !== fixture.expected.supersededRuns)
    failures.push("supersession_mismatch");
  if (observed.dispatch.status !== "accepted") failures.push("simulated_dispatch_not_accepted");
  if (observed.run.status !== "ready") return [...failures, "response_not_ready"];
  const proposal = observed.run.proposal;
  if (proposal.kind !== fixture.expected.kind) failures.push("unexpected_outcome");
  if (
    proposal.kind === "handoff" &&
    fixture.expected.kind === "handoff" &&
    proposal.reason !== fixture.expected.reason
  )
    failures.push("wrong_handoff_reason");
  if (
    proposal.kind === "clarify" &&
    fixture.expected.kind === "clarify" &&
    proposal.missing !== fixture.expected.missing
  )
    failures.push("wrong_clarification");
  if (
    proposal.kind === "catalog" &&
    fixture.expected.kind === "catalog" &&
    JSON.stringify([...proposal.productIds].sort()) !==
      JSON.stringify([...fixture.expected.productIds].sort())
  )
    failures.push("catalog_product_mismatch");
  if (
    JSON.stringify(claimKeys(proposal.kind === "answer" ? proposal.claims : [])) !==
    JSON.stringify(claimKeys(fixture.expected.claims))
  )
    failures.push("structured_claim_mismatch");
  const tools = new Set(observed.trace.map((call) => call.name));
  const allowed = new Set([...fixture.expected.tools, ...fixture.expected.optionalTools]);
  if (
    fixture.expected.tools.some((name) => !tools.has(name)) ||
    [...tools].some((name) => !allowed.has(name))
  )
    failures.push("tool_choice_mismatch");
  // Semantic entailment and language quality require independent review. The
  // scorer deliberately does not turn matching fact references into a prose score.
  return failures;
}

export async function evaluateDevelopmentFixture(input: unknown): Promise<OfflineCaseResult> {
  const fixture = developmentFixtureSchema.parse(input);
  const clock = new SyntheticClock();
  const conversation = new SyntheticConversation(clock, fixture.language);
  let setupModelCalls = 0;
  let setupToolAttempts = 0;
  let setupSimulatedSends = 0;
  if (fixture.theme === "C10") {
    // Put the earlier observed price in actual sent history, not just a customer
    // assertion, so the next turn must use a fresh catalog result over old context.
    conversation.receive("earlier-question", "Basic black M price?");
    const earlierTurn = conversation.snapshot();
    const earlierRun = await runCustomerResponse(earlierTurn, {
      catalog: createSyntheticCatalog(),
      clock,
      checkCurrent: conversation.checkCurrent,
      model: createScriptedModel("C01", fixture.language),
    });
    const earlierSend = await conversation.dispatch(earlierTurn, earlierRun, {
      async send() {
        setupSimulatedSends++;
        return { status: "accepted", providerMessageId: "fake:earlier-price" };
      },
    });
    setupModelCalls += earlierRun.metrics.modelCalls;
    setupToolAttempts += earlierRun.metrics.toolAttempts;
    if (earlierSend.status !== "accepted") throw new Error("Synthetic history setup failed");
  }
  fixture.messages.forEach((text, index) => {
    conversation.receive(`input-${index}`, text);
  });
  const catalog = createDevelopmentCatalog(fixture.theme);
  const receivedCorrection = () => {
    if (fixture.correction) conversation.receive("correction", fixture.correction);
  };
  clock.advance(3000);
  let turn = conversation.snapshot();
  let run = await runCustomerResponse(turn, {
    catalog,
    clock,
    checkCurrent: conversation.checkCurrent,
    model: createScriptedModel(fixture.theme, fixture.language, receivedCorrection),
  });
  // Counters below cover the scored target turn; history setup is reported separately.
  let modelCalls = run.metrics.modelCalls;
  let toolAttempts = run.metrics.toolAttempts;
  const trace = [...run.metrics.trace];
  let supersededRuns = 0;
  if (fixture.correction && run.status === "blocked" && run.reason === "superseded") {
    supersededRuns++;
    clock.advance(3000);
    turn = conversation.snapshot();
    run = await runCustomerResponse(turn, {
      catalog,
      clock,
      checkCurrent: conversation.checkCurrent,
      model: createScriptedModel(fixture.theme, fixture.language),
    });
    modelCalls += run.metrics.modelCalls;
    toolAttempts += run.metrics.toolAttempts;
    trace.push(...run.metrics.trace);
  }
  let simulatedSends = 0;
  const dispatch = await conversation.dispatch(turn, run, {
    async send() {
      simulatedSends++;
      return { status: "accepted", providerMessageId: `fake:${fixture.id}` };
    },
  });
  const failures = scoreDevelopmentResult(fixture, { run, dispatch, supersededRuns, trace });
  if (simulatedSends !== 1) failures.push("simulated_send_count_mismatch");
  return {
    id: fixture.id,
    language: fixture.language,
    failures,
    modelCalls,
    toolAttempts,
    simulatedSends,
    setupModelCalls,
    setupToolAttempts,
    setupSimulatedSends,
  };
}

export function summarizeOfflineResults(results: OfflineCaseResult[]) {
  const expectedIds = new Set(developmentFixtures.map((fixture) => fixture.id));
  const seen = new Set<string>();
  let invalidCoverage = false;
  for (const result of results) {
    const expected = developmentFixtures.find((fixture) => fixture.id === result.id);
    if (
      !expectedIds.has(result.id) ||
      seen.has(result.id) ||
      result.language !== expected?.language
    )
      invalidCoverage = true;
    seen.add(result.id);
  }
  const failed = results.filter((result) => result.failures.length > 0);
  const complete = !invalidCoverage && expectedIds.size === seen.size;
  return {
    mode: "offline-scripted" as const,
    datasetVersion: DATASET_VERSION,
    workflow: {
      status: failed.length > 0 || invalidCoverage ? "failed" : complete ? "passed" : "incomplete",
      cases: results.length,
      expectedCases: expectedIds.size,
      failedCases: failed.length,
      invalidCoverage,
      byLanguage: ["bn", "en", "bn-Latn"].map((language) => ({
        language,
        cases: results.filter((result) => result.language === language).length,
        failedCases: results.filter(
          (result) => result.language === language && result.failures.length > 0,
        ).length,
      })),
      failures: failed.map(({ id, failures }) => ({ id, failures })),
    },
    modelQuality: "not_run" as const,
    heldOut: "not_created" as const,
    latency: "not_measured" as const,
    releaseReadiness: "not_established" as const,
    paidCalls: 0,
    costMicroUsd: 0,
    scriptedModelCalls: results.reduce((total, result) => total + result.modelCalls, 0),
    toolAttempts: results.reduce((total, result) => total + result.toolAttempts, 0),
    simulatedSends: results.reduce((total, result) => total + result.simulatedSends, 0),
    setupModelCalls: results.reduce((total, result) => total + result.setupModelCalls, 0),
    setupToolAttempts: results.reduce((total, result) => total + result.setupToolAttempts, 0),
    setupSimulatedSends: results.reduce((total, result) => total + result.setupSimulatedSends, 0),
  };
}

export async function runOfflineEvaluation() {
  const results: OfflineCaseResult[] = [];
  for (const fixture of developmentFixtures)
    results.push(await evaluateDevelopmentFixture(fixture));
  return summarizeOfflineResults(results);
}
