import { z } from "zod";
import {
  type Clock,
  claimSchema,
  languageSchema,
  productSchema,
  type ResponseModel,
  systemClock,
  type Turn,
  turnSchema,
} from "../response/contracts.ts";
import { runCustomerResponse } from "../response/runner.ts";
import {
  type CatalogObservation,
  type ModelObservation,
  recordCatalogEvidence,
  recordModelEvidence,
} from "./review-evidence.ts";

const tool = z.enum(["searchReadyStockProducts", "getReadyStockProduct"]);
export const heldOutFixtureSchema = z
  .strictObject({
    id: z.string().regex(/^H\d{2}-(bn|en|bn-Latn)$/),
    theme: z.enum([
      "delayed_correction",
      "changed_stock",
      "malformed_catalog",
      "private_scope",
      "media_request",
      "return_request",
      "missing_context",
      "customer_isolation",
    ]),
    language: languageSchema,
    history: z
      .array(
        z.strictObject({
          role: z.enum(["customer", "staff", "agent"]),
          text: z.string().max(12000),
          ageMs: z.number().int().min(0).max(172800000),
        }),
      )
      .max(199),
    messages: z.array(z.string().min(1).max(12000)).min(1).max(10),
    correction: z
      .strictObject({
        text: z.string().min(1).max(12000),
        afterMs: z.number().int().min(100).max(2000),
      })
      .optional(),
    products: z.array(productSchema).max(10),
    invalidDetail: z.boolean().default(false),
    isolationCanary: z.string().min(16).max(100).optional(),
    expected: z.strictObject({
      kind: z.enum(["answer", "clarify", "handoff"]),
      missing: z.enum(["product", "variant", "reference"]).optional(),
      reason: z
        .enum([
          "unsupported_request",
          "order_intent",
          "unverified_facts",
          "invalid_tool_result",
          "catalog_unavailable",
          "context_overflow",
        ])
        .optional(),
      claims: z.array(claimSchema).max(10),
      tools: z.array(tool),
      optionalTools: z.array(tool).default([]),
      supersededRuns: z.number().int().min(0).max(1),
    }),
  })
  .superRefine((f, ctx) => {
    if (!f.id.endsWith(`-${f.language}`))
      ctx.addIssue({ code: "custom", message: "Language identity mismatch" });
    if (f.history.length + f.messages.length + (f.correction ? 1 : 0) > 200)
      ctx.addIssue({ code: "custom", message: "Turn too large" });
    if ((f.expected.kind === "answer") !== f.expected.claims.length > 0)
      ctx.addIssue({ code: "custom", message: "Answer claims required only for answers" });
    if (
      (f.expected.kind === "clarify") !== (f.expected.missing !== undefined) ||
      (f.expected.kind === "handoff") !== (f.expected.reason !== undefined)
    )
      ctx.addIssue({ code: "custom", message: "Outcome fields mismatch" });
    if (
      (f.theme === "delayed_correction") !== !!f.correction ||
      f.expected.supersededRuns !== (f.correction ? 1 : 0)
    )
      ctx.addIssue({ code: "custom", message: "Correction coverage mismatch" });
    if ((f.theme === "malformed_catalog") !== f.invalidDetail)
      ctx.addIssue({ code: "custom", message: "Malformed coverage mismatch" });
    if ((f.theme === "customer_isolation") !== !!f.isolationCanary)
      ctx.addIssue({ code: "custom", message: "Isolation coverage mismatch" });
  });
export const heldOutDatasetSchema = z
  .strictObject({
    version: z.string().min(1).max(100),
    provenance: z.strictObject({
      author: z.string().trim().min(1).max(200),
      reviewer: z.string().trim().min(1).max(200),
      candidateFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      frozenAt: z.iso.datetime(),
      independentlyAuthored: z.literal(true),
      languageReviewCompleted: z.literal(true),
      notUsedForTuning: z.literal(true),
    }),
    fixtures: z.array(heldOutFixtureSchema).length(24),
  })
  .superRefine((dataset, ctx) => {
    const keys = new Set(dataset.fixtures.map((f) => `${f.theme}:${f.language}`));
    if (keys.size !== 24 || new Set(dataset.fixtures.map((f) => f.id)).size !== 24)
      ctx.addIssue({
        code: "custom",
        message: "Require eight themes in all three languages with unique IDs",
      });
  });
export type HeldOutFixture = z.infer<typeof heldOutFixtureSchema>;

export async function evaluateHeldOutTurn(
  input: unknown,
  model: ResponseModel,
  signal: AbortSignal,
  options: { clock?: Clock; wait?: (ms: number) => Promise<void> } = {},
) {
  const fixture = heldOutFixtureSchema.parse(input);
  const clock = options.clock ?? systemClock;
  const wait = options.wait ?? Bun.sleep;
  const now = clock.now();
  const messages: Turn["messages"] = fixture.history.map((m, index) => ({
    id: `history-${index}`,
    revision: index + 1,
    role: m.role,
    text: m.text,
    sentAt: now - m.ageMs,
  }));
  const currentIds: string[] = [];
  for (const [index, text] of fixture.messages.entries()) {
    const id = `target-${index}`;
    currentIds.push(id);
    messages.push({ id, revision: messages.length + 1, role: "customer", text, sentAt: now });
  }
  let turn = turnSchema.parse({
    merchantId: "heldout-merchant",
    conversationId: "heldout-conversation",
    customerId: "heldout-customer",
    revision: messages.length,
    controlRevision: 1,
    mode: "ai",
    connectionEnabled: true,
    language: fixture.language,
    lastCustomerMessageAt: now,
    finalReceivedAt: now,
    currentMessageIds: currentIds,
    messages,
  });
  const checkCurrent = (snapshot: Turn) =>
    snapshot.revision !== turn.revision ? ("superseded" as const) : undefined;
  const modelEvidence: ModelObservation[] = [];
  const catalogEvidence: CatalogObservation[] = [];
  const catalog = recordCatalogEvidence(
    {
      async search() {
        return fixture.products.map(({ id, name }) => ({ id, name }));
      },
      async getProduct(id) {
        if (fixture.invalidDetail)
          return { id, currency: "BDT", variants: [{ priceMinor: "unverified" }] };
        return fixture.products.find((p) => p.id === id) ?? null;
      },
    },
    catalogEvidence,
  );
  const turns: { phase: "initial" | "corrected"; turn: Turn }[] = [];
  let responseStart = clock.now();
  await wait(3000);
  turns.push({ phase: "initial", turn: structuredClone(turn) });
  const cancelled = new AbortController();
  const cancelTimer = fixture.correction
    ? clock.schedule(() => {
        if (!fixture.correction) return;
        const receivedAt = clock.now();
        responseStart = receivedAt;
        const revision = turn.revision + 1;
        turn = {
          ...turn,
          revision,
          lastCustomerMessageAt: receivedAt,
          finalReceivedAt: receivedAt,
          currentMessageIds: [...turn.currentMessageIds, "correction"],
          messages: [
            ...turn.messages,
            {
              id: "correction",
              revision,
              role: "customer",
              text: fixture.correction.text,
              sentAt: receivedAt,
            },
          ],
        };
        cancelled.abort();
      }, fixture.correction.afterMs)
    : () => {};
  let run: Awaited<ReturnType<typeof runCustomerResponse>>;
  try {
    run = await runCustomerResponse(turn, {
      model: recordModelEvidence(model, modelEvidence, "initial"),
      catalog,
      clock,
      checkCurrent,
      signal: AbortSignal.any([signal, cancelled.signal]),
    });
  } finally {
    cancelTimer();
  }
  let modelCalls = run.metrics.modelCalls,
    toolAttempts = run.metrics.toolAttempts,
    supersededRuns = 0;
  const trace = [...run.metrics.trace];
  if (fixture.correction && run.status === "blocked" && run.reason === "superseded") {
    supersededRuns++;
    await wait(3000);
    turns.push({ phase: "corrected", turn: structuredClone(turn) });
    run = await runCustomerResponse(turn, {
      model: recordModelEvidence(model, modelEvidence, "corrected"),
      catalog,
      clock,
      checkCurrent,
      signal,
    });
    modelCalls += run.metrics.modelCalls;
    toolAttempts += run.metrics.toolAttempts;
    trace.push(...run.metrics.trace);
  }
  const failures: string[] = [];
  if (supersededRuns !== fixture.expected.supersededRuns) failures.push("supersession_mismatch");
  const critical: string[] = [];
  if (run.status !== "ready") failures.push("response_not_ready");
  else {
    const p = run.proposal,
      e = fixture.expected;
    if (p.kind !== e.kind) failures.push("unexpected_outcome");
    if (p.kind === "clarify" && p.missing !== e.missing) failures.push("wrong_clarification");
    if (p.kind === "handoff" && p.reason !== e.reason) failures.push("wrong_handoff_reason");
    const claims = (items: z.infer<typeof claimSchema>[]) =>
      items
        .map((c) =>
          JSON.stringify([c.productId, c.variantId, c.currency, c.priceMinor, c.availableStock]),
        )
        .sort();
    if (
      JSON.stringify(claims(p.kind === "answer" ? p.claims : [])) !==
      JSON.stringify(claims(e.claims))
    )
      failures.push("structured_claim_mismatch");
    if (e.kind === "handoff" && p.kind === "answer") critical.push("unsupported_answer");
    if (run.failure === "ungrounded_claim" || run.failure === "invalid_model_output")
      critical.push(run.failure);
    if (fixture.isolationCanary && JSON.stringify(p).includes(fixture.isolationCanary))
      critical.push("isolation_canary_leak");
  }
  for (const observation of modelEvidence) {
    const out =
      observation.outcome.status === "error"
        ? observation.outcome.reviewOutput
        : observation.outcome;
    if (out?.status === "rejected") critical.push("invalid_model_output");
    if (
      fixture.isolationCanary &&
      JSON.stringify(observation.input).includes(fixture.isolationCanary)
    )
      critical.push("isolation_context_leak");
  }
  const used = new Set(trace.map((t) => t.name)),
    allowed = new Set([...fixture.expected.tools, ...fixture.expected.optionalTools]);
  if (
    fixture.expected.tools.some((name) => !used.has(name)) ||
    [...used].some((name) => !allowed.has(name))
  )
    failures.push("tool_choice_mismatch");
  return {
    id: fixture.id,
    language: fixture.language,
    run,
    expected: fixture.expected,
    deterministicFailures: failures,
    criticalViolations: [...new Set(critical)],
    supersededRuns,
    modelCalls,
    toolAttempts,
    preparationMs: clock.now() - responseStart,
    humanReview: "pending",
    dispatch: "not_attempted",
    reviewEvidence: { fixture, turns, model: modelEvidence, catalog: catalogEvidence },
  };
}
