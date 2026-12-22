import { z } from "zod";
import {
  type BlockedReason,
  CatalogReadError,
  type Clock,
  catalogSearchSchema,
  emitResponseRunEvent,
  type FailureReason,
  type Language,
  ModelExecutionError,
  modelStepSchema,
  type Product,
  productSchema,
  type ReadyStockCatalog,
  type ResponseModel,
  type ResponseRunEvent,
  type RunMetrics,
  type RunResult,
  systemClock,
  type ToolCall,
  type ToolExchange,
  type Turn,
  turnSchema,
} from "./contracts.ts";

const limitsSchema = z.strictObject({
  modelCalls: z.number().int().min(1).max(3).default(3),
  toolAttempts: z.number().int().min(1).max(4).default(4),
  deadlineMs: z.number().int().min(1).max(30000).default(30000),
  readTimeoutMs: z.number().int().min(1).max(5000).default(5000),
});

class RunFault extends Error {
  constructor(readonly reason: FailureReason | "cancelled" | "read_timeout") {
    super(reason);
  }
}

export const handoffText: Record<Language, string> = {
  bn: "এখন তথ্যটি নিশ্চিত করতে পারছি না। কথোপকথনটি দোকানের কর্মীদের কাছে দিচ্ছি।",
  en: "I can’t verify that information right now. I’m passing this conversation to the shop’s staff.",
  "bn-Latn":
    "Ekhon totthota confirm korte parchi na. Kothopokothonta shop-er staff-er kache dicchi.",
};

export function failureHandoffText(reason: FailureReason, language: Language) {
  if (reason !== "budget_exhausted" && reason !== "model_unavailable" && reason !== "deadline")
    return handoffText[language];
  const unavailable: Record<Language, string> = {
    bn: "এই মুহূর্তে স্বয়ংক্রিয়ভাবে সাহায্য করতে পারছি না। কথোপকথনটি দোকানের কর্মীদের কাছে দিচ্ছি।",
    en: "Automatic assistance is unavailable right now. I’m passing this conversation to the shop’s staff.",
    "bn-Latn":
      "Ekhon automatic bhabe help korte parchi na. Kothopokothonta shop-er staff-er kache dicchi.",
  };
  return unavailable[language];
}

export function turnReadyAt(firstReceivedAt: number, lastReceivedAt: number) {
  if (
    !Number.isSafeInteger(firstReceivedAt) ||
    firstReceivedAt < 0 ||
    !Number.isSafeInteger(lastReceivedAt) ||
    lastReceivedAt < firstReceivedAt
  ) {
    throw new Error("Invalid turn timestamps");
  }
  return Math.min(firstReceivedAt + 15000, lastReceivedAt + 3000);
}

function boundedContext(turn: Turn, now: number) {
  const current = new Set(turn.currentMessageIds);
  const ids = new Set<string>();
  let previousRevision = -1;
  for (const message of turn.messages) {
    if (
      ids.has(message.id) ||
      message.revision <= previousRevision ||
      message.revision > turn.revision
    ) {
      throw new RunFault("context_overflow");
    }
    ids.add(message.id);
    previousRevision = message.revision;
  }
  if (
    current.size !== turn.currentMessageIds.length ||
    turn.currentMessageIds.some(
      (id) => !turn.messages.some((m) => m.id === id && m.role === "customer"),
    )
  ) {
    throw new RunFault("context_overflow");
  }
  const messages: Turn["messages"] = [];
  let length = 0;
  for (const message of turn.messages
    .filter((m) => m.sentAt >= now - 86400000 && m.sentAt <= now)
    .reverse()) {
    if (messages.length === 20 || length + message.text.length > 12000) break;
    messages.unshift(message);
    length += message.text.length;
  }
  if (turn.currentMessageIds.some((id) => !messages.some((m) => m.id === id))) {
    throw new RunFault("context_overflow");
  }
  return { messages, contextTruncated: messages.length !== turn.messages.length };
}

async function boundedCall<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  clock: Clock,
  duration: number,
  timeout: "deadline" | "read_timeout",
  outer?: AbortSignal,
): Promise<T> {
  if (outer?.aborted) throw new RunFault("cancelled");
  if (duration <= 0) throw new RunFault("deadline");
  const controller = new AbortController();
  let onAbort = () => {};
  let cancelTimer = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => {
      reject(new RunFault("cancelled"));
      controller.abort();
    };
    outer?.addEventListener("abort", onAbort, { once: true });
    cancelTimer = clock.schedule(() => {
      reject(new RunFault(timeout));
      controller.abort();
    }, duration);
  });
  try {
    // The race also handles adapters that ignore cancellation. Late resolutions
    // and rejections remain observed, but cannot become a completed response.
    return await Promise.race([
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw new RunFault("cancelled");
        return operation(controller.signal);
      }),
      interrupted,
    ]);
  } finally {
    cancelTimer();
    outer?.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

export async function runCustomerResponse(
  input: unknown,
  dependencies: {
    model: ResponseModel;
    catalog: ReadyStockCatalog;
    checkCurrent: (turn: Turn) => BlockedReason | undefined;
    clock?: Clock;
    signal?: AbortSignal;
    limits?: z.input<typeof limitsSchema>;
    onEvent?: (event: ResponseRunEvent) => void;
  },
): Promise<RunResult> {
  const turn = turnSchema.parse(input);
  const limits = limitsSchema.parse(dependencies.limits ?? {});
  const clock = dependencies.clock ?? systemClock;
  const deadline = turn.finalReceivedAt + limits.deadlineMs;
  const metrics: RunMetrics = { modelCalls: 0, toolAttempts: 0, trace: [] };
  const context = {
    merchantId: turn.merchantId,
    conversationId: turn.conversationId,
    customerId: turn.customerId,
    revision: turn.revision,
    controlRevision: turn.controlRevision,
  };
  const current = (): BlockedReason | undefined => {
    const changed = dependencies.checkCurrent(turn);
    if (changed) return changed;
    if (!turn.connectionEnabled) return "access_revoked";
    if (turn.mode !== "ai") return "human_control";
    if (turn.lastCustomerMessageAt > clock.now() || turn.finalReceivedAt > clock.now()) {
      return "invalid_timestamp";
    }
    if (clock.now() >= turn.lastCustomerMessageAt + 24 * 60 * 60 * 1000) return "window_expired";
    if (dependencies.signal?.aborted) return "cancelled";
    return undefined;
  };
  const remaining = () => deadline - clock.now();
  const evidence = new Map<string, Product>();
  const searchEvidence = new Map<string, string>();
  let searched = false;
  const exchanges: ToolExchange[] = [];

  async function read(call: ToolCall): Promise<ToolExchange["result"]> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (current()) throw new RunFault("cancelled");
      if (remaining() <= 0) throw new RunFault("deadline");
      if (metrics.toolAttempts >= limits.toolAttempts) throw new RunFault("budget_exhausted");
      metrics.toolAttempts++;
      const duration = Math.min(limits.readTimeoutMs, remaining());
      const startedAt = clock.now();
      try {
        const raw = await boundedCall(
          (signal) =>
            call.name === "searchReadyStockProducts"
              ? dependencies.catalog.search(call.arguments.query, { signal })
              : dependencies.catalog.getProduct(call.arguments.productId, { signal }),
          clock,
          duration,
          duration < limits.readTimeoutMs ? "deadline" : "read_timeout",
          dependencies.signal,
        );
        const parsed =
          call.name === "searchReadyStockProducts"
            ? catalogSearchSchema.safeParse(raw)
            : productSchema.safeParse(raw);
        if (
          !parsed.success ||
          (call.name === "getReadyStockProduct" &&
            !Array.isArray(parsed.data) &&
            parsed.data.id !== call.arguments.productId)
        ) {
          metrics.trace.push({ name: call.name, attempt, outcome: "invalid" });
          throw new RunFault("invalid_tool_result");
        }
        metrics.trace.push({ name: call.name, attempt, outcome: "success" });
        emitResponseRunEvent(dependencies.onEvent, {
          operation: "catalog",
          tool: call.name,
          attempt,
          outcome: "success",
          durationMs: Math.max(0, clock.now() - startedAt),
        });
        return parsed.data;
      } catch (error) {
        emitResponseRunEvent(dependencies.onEvent, {
          operation: "catalog",
          tool: call.name,
          attempt,
          outcome: "error",
          durationMs: Math.max(0, clock.now() - startedAt),
          failure: error instanceof RunFault ? error.reason : "catalog_unavailable",
        });
        if (error instanceof RunFault && error.reason !== "read_timeout") throw error;
        const timedOut = error instanceof RunFault && error.reason === "read_timeout";
        metrics.trace.push({
          name: call.name,
          attempt,
          outcome: timedOut ? "timeout" : "unavailable",
        });
        const transient = timedOut || (error instanceof CatalogReadError && error.transient);
        if (!transient || attempt === 2) throw new RunFault("catalog_unavailable");
      }
    }
    throw new RunFault("catalog_unavailable");
  }

  try {
    const blocked = current();
    if (blocked) return { status: "blocked", reason: blocked, metrics, context };
    const modelContext = boundedContext(turn, clock.now());
    while (metrics.modelCalls < limits.modelCalls) {
      const changed = current();
      if (changed) return { status: "blocked", reason: changed, metrics, context };
      if (remaining() <= 0) throw new RunFault("deadline");
      metrics.modelCalls++;
      let raw: unknown;
      const startedAt = clock.now();
      try {
        raw = await boundedCall(
          (signal) =>
            dependencies.model.complete(
              {
                ...structuredClone(modelContext),
                language: turn.language,
                exchanges: structuredClone(exchanges),
              },
              { signal },
            ),
          clock,
          remaining(),
          "deadline",
          dependencies.signal,
        );
        emitResponseRunEvent(dependencies.onEvent, {
          operation: "model",
          attempt: metrics.modelCalls,
          outcome: "success",
          durationMs: Math.max(0, clock.now() - startedAt),
        });
      } catch (error) {
        const reason =
          error instanceof ModelExecutionError
            ? error.failure
            : error instanceof RunFault
              ? error.reason
              : "model_unavailable";
        emitResponseRunEvent(dependencies.onEvent, {
          operation: "model",
          attempt: metrics.modelCalls,
          outcome: "error",
          durationMs: Math.max(0, clock.now() - startedAt),
          failure: reason,
        });
        if (error instanceof RunFault) throw error;
        throw new RunFault(
          error instanceof ModelExecutionError ? error.failure : "model_unavailable",
        );
      }
      const stale = current();
      if (stale) return { status: "blocked", reason: stale, metrics, context };
      if (remaining() <= 0) throw new RunFault("deadline");
      const step = modelStepSchema.safeParse(raw);
      if (!step.success) throw new RunFault("invalid_model_output");
      if (step.data.kind === "final") {
        let proposal = step.data.proposal;
        if (proposal.kind === "greeting") {
          const greetings: Record<Language, string> = {
            en: "Hello! How can I help with T-shirts?",
            bn: "হ্যালো! টি-শার্ট সম্পর্কে কী জানতে চান?",
            "bn-Latn": "Hello! T-shirt niye ki jante chan?",
          };
          proposal = { ...proposal, text: greetings[turn.language] };
        }
        if (proposal.kind === "catalog") {
          if (
            !searched ||
            proposal.productIds.some((id) => !searchEvidence.has(id)) ||
            (proposal.productIds.length === 0 && searchEvidence.size > 0)
          )
            throw new RunFault("ungrounded_claim");
          const names = proposal.productIds.map((id) => {
            const name = searchEvidence.get(id);
            if (
              !name ||
              /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/u.test(name) ||
              /https?:\/\/|www\./iu.test(name)
            )
              throw new RunFault("invalid_tool_result");
            // Product labels are untrusted data. Explicit quotes distinguish a
            // label containing words like "Free Delivery" from a shop policy.
            return JSON.stringify(name);
          });
          const list = names.join(", ");
          const catalogCopy: Record<Language, string> = {
            en: names.length
              ? `Product names in our T-shirt catalog: ${list}. Which one would you like to know about?`
              : "I couldn’t find a matching T-shirt. Which product are you looking for?",
            bn: names.length
              ? `আমাদের টি-শার্ট ক্যাটালগের পণ্যের নাম: ${list}। কোনটি সম্পর্কে জানতে চান?`
              : "মিলে যায় এমন টি-শার্ট খুঁজে পাইনি। কোন পণ্যটি খুঁজছেন?",
            "bn-Latn": names.length
              ? `Amader T-shirt catalog-er product-er naam: ${list}. Konta niye jante chan?`
              : "Matching T-shirt khuje paini. Kon product khujchen?",
          };
          const rendered = catalogCopy[turn.language];
          if (rendered.length > 1500) throw new RunFault("context_overflow");
          proposal = { ...proposal, text: rendered };
        }
        if (proposal.kind === "answer") {
          for (const claim of proposal.claims) {
            const product = evidence.get(claim.productId);
            const variant = product?.variants.find((item) => item.id === claim.variantId);
            if (
              !product ||
              !variant ||
              product.currency !== claim.currency ||
              variant.priceMinor !== claim.priceMinor ||
              variant.availableStock !== claim.availableStock
            ) {
              throw new RunFault("ungrounded_claim");
            }
          }
        }
        // References validate structured facts, not the entailment of free prose.
        // This runner is not connected to production dispatch or a quality gate.
        return { status: "ready", proposal, metrics, context };
      }
      if (metrics.modelCalls === limits.modelCalls) throw new RunFault("budget_exhausted");
      const result = await read(step.data);
      const invalidated = current();
      if (invalidated) return { status: "blocked", reason: invalidated, metrics, context };
      if (remaining() <= 0) throw new RunFault("deadline");
      if (!Array.isArray(result)) evidence.set(result.id, result);
      else {
        searched = true;
        for (const item of result) searchEvidence.set(item.id, item.name);
      }
      exchanges.push({ call: step.data, result });
    }
    throw new RunFault("budget_exhausted");
  } catch (error) {
    const blocked = current();
    if (blocked) return { status: "blocked", reason: blocked, metrics, context };
    if (
      !(error instanceof RunFault) ||
      error.reason === "cancelled" ||
      error.reason === "read_timeout"
    ) {
      throw error;
    }
    return {
      status: "ready",
      failure: error.reason,
      metrics,
      context,
      proposal: {
        kind: "handoff",
        reason: error.reason,
        text: failureHandoffText(error.reason, turn.language),
      },
    };
  }
}
