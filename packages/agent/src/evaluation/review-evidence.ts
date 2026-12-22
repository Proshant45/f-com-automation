import { ModelBudgetError } from "../providers/budget.ts";
import { ModelProviderError } from "../providers/meta.ts";
import {
  CatalogReadError,
  catalogSearchSchema,
  productSchema,
  type ReadyStockCatalog,
  type ResponseModel,
  type ToolCall,
  type ToolExchange,
} from "../response/contracts.ts";
import { captureModelReviewOutput, type ModelReviewOutput } from "../response/review-output.ts";

export type ModelObservation = {
  phase: "initial" | "corrected";
  input: Parameters<ResponseModel["complete"]>[0];
  outcome:
    | { status: "pending" }
    | ModelReviewOutput
    | {
        status: "error";
        category: "provider" | "budget" | "unknown";
        reason: string;
        reviewOutput?: ModelReviewOutput;
      };
};
export type CatalogObservation = {
  call: ToolCall;
  outcome:
    | { status: "pending" }
    | { status: "returned"; result: ToolExchange["result"] }
    | { status: "error"; reason: "transient" | "permanent" | "invalid_result" | "unknown" };
};

export function recordModelEvidence(
  model: ResponseModel,
  observations: ModelObservation[],
  phase: ModelObservation["phase"],
): ResponseModel {
  return {
    async complete(input, options) {
      const observation: ModelObservation = {
        phase,
        input: structuredClone(input),
        outcome: { status: "pending" },
      };
      observations.push(observation);
      try {
        const output = await model.complete(input, options);
        observation.outcome = captureModelReviewOutput(output);
        return output;
      } catch (error) {
        observation.outcome =
          error instanceof ModelProviderError
            ? {
                status: "error",
                category: "provider",
                reason: error.reason,
                ...(error.reviewOutput ? { reviewOutput: error.reviewOutput } : {}),
              }
            : error instanceof ModelBudgetError
              ? { status: "error", category: "budget", reason: error.reason }
              : { status: "error", category: "unknown", reason: "model_exception" };
        throw error;
      }
    },
  };
}

export function recordCatalogEvidence(
  catalog: ReadyStockCatalog,
  observations: CatalogObservation[],
): ReadyStockCatalog {
  async function read(call: ToolCall, options: { signal: AbortSignal }) {
    const observation: CatalogObservation = {
      call: structuredClone(call),
      outcome: { status: "pending" },
    };
    observations.push(observation);
    try {
      const raw =
        call.name === "searchReadyStockProducts"
          ? await catalog.search(call.arguments.query, options)
          : await catalog.getProduct(call.arguments.productId, options);
      const parsed =
        call.name === "searchReadyStockProducts"
          ? catalogSearchSchema.safeParse(raw)
          : productSchema.safeParse(raw);
      observation.outcome = parsed.success
        ? { status: "returned", result: parsed.data }
        : { status: "error", reason: "invalid_result" };
      return raw;
    } catch (error) {
      observation.outcome = {
        status: "error",
        reason:
          error instanceof CatalogReadError
            ? error.transient
              ? "transient"
              : "permanent"
            : "unknown",
      };
      throw error;
    }
  }
  return {
    search: (query, options) =>
      read({ kind: "tool", name: "searchReadyStockProducts", arguments: { query } }, options),
    getProduct: (productId, options) =>
      read({ kind: "tool", name: "getReadyStockProduct", arguments: { productId } }, options),
  };
}
