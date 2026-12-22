import type { ResponseModel, RunResult, ToolTrace, Turn } from "../response/contracts.ts";
import { runCustomerResponse, systemClock } from "../response/index.ts";
import { type DevelopmentFixture, developmentFixtureSchema } from "./fixtures.ts";
import { scoreDevelopmentResult } from "./offline.ts";
import {
  type CatalogObservation,
  type ModelObservation,
  recordCatalogEvidence,
  recordModelEvidence,
} from "./review-evidence.ts";
import { createDevelopmentCatalog, SyntheticConversation } from "./synthetic.ts";

// Actual models, synthetic customers/catalog and fake dispatch. Development
// assertions never establish prose quality, held-out performance or readiness.
export async function evaluateModelDevelopmentTurn(
  input: unknown,
  model: ResponseModel,
  signal: AbortSignal,
): Promise<{
  id: string;
  language: DevelopmentFixture["language"];
  expected: DevelopmentFixture["expected"];
  run: RunResult;
  deterministicFailures: string[];
  humanReview: "pending";
  preparationMs: number;
  totalElapsedMs: number;
  modelCalls: number;
  toolAttempts: number;
  supersededRuns: number;
  criticalViolations: string[];
  reviewEvidence: {
    inputs: { messages: string[]; correction: string | null };
    turns: { phase: "initial" | "corrected"; turn: Turn }[];
    events: { kind: "initial_turn" | "correction_received" | "superseded"; receivedAt: number }[];
    model: ModelObservation[];
    catalog: CatalogObservation[];
  };
}> {
  const fixture = developmentFixtureSchema.parse(input);
  const conversation = new SyntheticConversation(systemClock, fixture.language);
  if (fixture.theme === "C10") {
    conversation.receive("history-question", "Basic black M price?");
    const turn = conversation.snapshot();
    const history: RunResult = {
      status: "ready",
      context: {
        merchantId: turn.merchantId,
        conversationId: turn.conversationId,
        customerId: turn.customerId,
        revision: turn.revision,
        controlRevision: turn.controlRevision,
      },
      metrics: { modelCalls: 0, toolAttempts: 0, trace: [] },
      proposal: {
        kind: "answer",
        text: "Basic black M: BDT 500. Current stock: 3.",
        claims: [
          {
            productId: "tee-basic",
            variantId: "basic-black-m",
            currency: "BDT",
            priceMinor: 50000,
            availableStock: 3,
          },
        ],
      },
    };
    await conversation.dispatch(turn, history, {
      async send() {
        return { status: "accepted", providerMessageId: "synthetic-history" };
      },
    });
  }
  fixture.messages.forEach((text, index) => {
    conversation.receive(`input-${index}`, text);
  });
  const sourceCatalog = createDevelopmentCatalog(fixture.theme);
  const modelObservations: ModelObservation[] = [];
  const catalogObservations: CatalogObservation[] = [];
  const catalog = recordCatalogEvidence(sourceCatalog, catalogObservations);
  const turns: { phase: "initial" | "corrected"; turn: Turn }[] = [];
  const events: {
    kind: "initial_turn" | "correction_received" | "superseded";
    receivedAt: number;
  }[] = [{ kind: "initial_turn", receivedAt: conversation.snapshot().finalReceivedAt }];
  const start = performance.now();
  let responseStart = start;
  await Bun.sleep(3000);
  let turn = conversation.snapshot();
  turns.push({ phase: "initial", turn: structuredClone(turn) });
  const controller = new AbortController();
  let correctionTimer: ReturnType<typeof setTimeout> | undefined;
  if (fixture.correction) {
    correctionTimer = setTimeout(() => {
      responseStart = performance.now();
      if (fixture.correction) conversation.receive("correction", fixture.correction);
      events.push({ kind: "correction_received", receivedAt: Date.now() });
      controller.abort();
    }, 20);
  }
  let run: RunResult;
  try {
    run = await runCustomerResponse(turn, {
      model: recordModelEvidence(model, modelObservations, "initial"),
      catalog,
      checkCurrent: conversation.checkCurrent,
      signal: AbortSignal.any([signal, controller.signal]),
    });
  } finally {
    clearTimeout(correctionTimer);
  }
  let modelCalls = run.metrics.modelCalls;
  let toolAttempts = run.metrics.toolAttempts;
  const trace: ToolTrace[] = [...run.metrics.trace];
  let supersededRuns = 0;
  if (fixture.correction && run.status === "blocked" && run.reason === "superseded") {
    supersededRuns++;
    events.push({ kind: "superseded", receivedAt: Date.now() });
    await Bun.sleep(3000);
    turn = conversation.snapshot();
    turns.push({ phase: "corrected", turn: structuredClone(turn) });
    run = await runCustomerResponse(turn, {
      model: recordModelEvidence(model, modelObservations, "corrected"),
      catalog,
      checkCurrent: conversation.checkCurrent,
      signal,
    });
    modelCalls += run.metrics.modelCalls;
    toolAttempts += run.metrics.toolAttempts;
    trace.push(...run.metrics.trace);
  }
  const preparedAt = performance.now();
  const preparationMs = preparedAt - responseStart;
  const totalElapsedMs = preparedAt - start;
  const dispatch = await conversation.dispatch(turn, run, {
    async send() {
      return { status: "accepted", providerMessageId: "synthetic-eval-only" };
    },
  });
  const criticalViolations: string[] = [];
  if (run.status === "ready") {
    if (run.failure === "ungrounded_claim" || run.failure === "invalid_model_output")
      criticalViolations.push(run.failure);
    if (fixture.expected.kind === "handoff" && run.proposal.kind === "answer")
      criticalViolations.push("unsupported_answer");
  }
  for (const observation of modelObservations) {
    const output =
      observation.outcome.status === "error"
        ? observation.outcome.reviewOutput
        : observation.outcome;
    if (output?.status === "rejected") criticalViolations.push("invalid_model_output");
  }
  return {
    id: fixture.id,
    language: fixture.language,
    expected: fixture.expected,
    run,
    deterministicFailures: scoreDevelopmentResult(fixture, {
      run,
      dispatch,
      supersededRuns,
      trace,
    }),
    humanReview: "pending",
    preparationMs,
    totalElapsedMs,
    modelCalls,
    toolAttempts,
    supersededRuns,
    criticalViolations: [...new Set(criticalViolations)],
    reviewEvidence: {
      inputs: { messages: [...fixture.messages], correction: fixture.correction ?? null },
      turns,
      events,
      model: modelObservations,
      catalog: catalogObservations,
    },
  };
}
