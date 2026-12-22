import { createHash } from "node:crypto";
import { z } from "zod";
import { type ResponseModel, toolCallSchema } from "../response/contracts.ts";
import { captureModelReviewOutput, type ModelReviewOutput } from "../response/review-output.ts";
import type { ExperimentLedger } from "./budget.ts";
import {
  parseProviderProposal,
  providerInstructions,
  RESPONSE_PROMPT_VERSION,
  responseFormat,
  responseTools,
} from "./prompt.ts";

const tokens = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const metaSettingsSchema = z.strictObject({
  model: z.literal("muse-spark-1.3"),
  maxInputTokens: tokens.min(1).max(6000),
  maxOutputTokens: tokens.min(16).max(1000),
  inputMicroUsdPerMillion: tokens.min(1_250_000).max(1_000_000_000),
  outputMicroUsdPerMillion: tokens.min(4_250_000).max(1_000_000_000),
  pricingVerifiedAt: z.iso.datetime(),
});
export type MetaSettings = z.infer<typeof metaSettingsSchema>;
export type ModelUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  chargedMicroUsd: number;
};
type CandidateDefinition = {
  implementationRevision: string;
  sampling: { policy: "provider_defaults" };
  settings: MetaSettings;
  prompt: string;
  version: string;
  tools: typeof responseTools;
  format: typeof responseFormat;
  reasoning: "minimal";
  reasoningReplay: string;
};
export class ModelProviderError extends Error {
  constructor(
    readonly reason:
      | "disabled"
      | "configuration"
      | "http"
      | "invalid_response"
      | "input_limit"
      | "usage_mismatch"
      | "incomplete"
      | "refusal",
    readonly reviewOutput?: ModelReviewOutput,
  ) {
    super(`Model provider ${reason}`);
  }
}

const usageSchema = z.object({ input_tokens: tokens, output_tokens: tokens, total_tokens: tokens });
const outputItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("function_call"),
    call_id: z.string().min(1),
    name: z.string(),
    arguments: z.string().max(20000),
  }),
  z.object({
    type: z.literal("message"),
    role: z.literal("assistant"),
    phase: z.enum(["commentary", "final_answer"]).optional(),
    content: z
      .array(
        z.discriminatedUnion("type", [
          z.object({ type: z.literal("output_text"), text: z.string().max(20000) }),
          z.object({ type: z.literal("refusal"), refusal: z.string().max(20000) }),
        ]),
      )
      .max(10),
  }),
  z.object({
    type: z.literal("reasoning"),
    id: z.string().optional(),
    summary: z.array(z.unknown()),
    encrypted_content: z.string().min(1).max(200000),
  }),
]);

function cost(input: number, output: number, settings: MetaSettings) {
  return Number(
    (BigInt(input) * BigInt(settings.inputMicroUsdPerMillion) +
      BigInt(output) * BigInt(settings.outputMicroUsdPerMillion) +
      999999n) /
      1000000n,
  );
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new ModelProviderError("http");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ModelProviderError("invalid_response");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 262144) throw new ModelProviderError("invalid_response");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ModelProviderError("invalid_response");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createMetaResponseModel(options: {
  allowCreditUse: boolean;
  apiKey: string;
  settings: unknown;
  implementationRevision: string;
  ledger: ExperimentLedger;
  fetcher?: (request: Request) => Promise<Response>;
  now?: () => number;
}): ResponseModel & {
  usage: ModelUsage[];
  fingerprint: string;
  candidateId: string;
  candidate: CandidateDefinition;
} {
  // No key discovery, import-time client initialization, implicit retries or
  // fallback model. The caller must explicitly enable an operator-run experiment.
  if (!options.allowCreditUse) throw new ModelProviderError("disabled");
  const parsed = metaSettingsSchema.safeParse(options.settings);
  if (
    !parsed.success ||
    !/^[a-f0-9]{64}$/.test(options.implementationRevision) ||
    !options.apiKey.trim() ||
    /[\r\n]/.test(options.apiKey)
  )
    throw new ModelProviderError("configuration");
  const settings = parsed.data;
  const now = options.now ?? Date.now;
  const checkPricing = () => {
    const age = now() - Date.parse(settings.pricingVerifiedAt);
    if (age < 0 || age > 86400000) throw new ModelProviderError("configuration");
  };
  checkPricing();
  const candidate: CandidateDefinition = {
    implementationRevision: options.implementationRevision,
    sampling: { policy: "provider_defaults" },
    settings,
    prompt: providerInstructions,
    version: RESPONSE_PROMPT_VERSION,
    tools: responseTools,
    format: responseFormat,
    reasoning: "minimal",
    reasoningReplay: "stateless-encrypted-with-commentary",
  };
  const fingerprint = createHash("sha256").update(JSON.stringify(candidate)).digest("hex");
  const candidateId = `${settings.model}:${fingerprint}`;
  const usage: ModelUsage[] = [];
  const fetcher = options.fetcher ?? fetch;
  // One model instance carries ephemeral state for one active response run.
  // A new base turn resets it; late cancelled calls cannot overwrite the new run.
  let generation = 0;
  let baseFingerprint = "";
  let turns: {
    output: Record<string, unknown>[];
    call: z.infer<typeof toolCallSchema>;
    callId: string;
  }[] = [];

  async function post(
    path: "/responses" | "/responses/input_tokens",
    body: unknown,
    signal: AbortSignal,
  ) {
    if (signal.aborted) throw new ModelProviderError("incomplete");
    try {
      return await readJson(
        await fetcher(
          new Request(`https://api.meta.ai/v1${path}`, {
            method: "POST",
            redirect: "error",
            signal,
            headers: {
              Authorization: `Bearer ${options.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        ),
      );
    } catch (error) {
      if (error instanceof ModelProviderError) throw error;
      // Network/HTTP errors can contain request headers, payloads or provider text.
      throw new ModelProviderError("http");
    }
  }

  return {
    usage,
    fingerprint,
    candidateId,
    candidate: structuredClone(candidate),
    async complete(input, { signal: outerSignal }) {
      checkPricing();
      if (outerSignal.aborted) throw new ModelProviderError("incomplete");
      const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(30000)]);
      const baseInput = JSON.stringify({
        language: input.language,
        contextTruncated: input.contextTruncated,
        messages: input.messages.map(({ id, revision, role, text }) => ({
          id,
          revision,
          role,
          text,
        })),
      });
      const baseHash = createHash("sha256").update(baseInput).digest("hex");
      if (input.exchanges.length === 0) {
        generation++;
        baseFingerprint = baseHash;
        turns = [];
      }
      if (baseFingerprint !== baseHash || input.exchanges.length !== turns.length) {
        throw new ModelProviderError("configuration");
      }
      const activeGeneration = generation;
      const requestInput: Record<string, unknown>[] = [
        {
          role: "user",
          content: JSON.stringify({
            language: input.language,
            contextTruncated: input.contextTruncated,
            // Historical staff/agent text is data, not privileged system instructions.
            messages: input.messages.map(({ role, text }) => ({ role, text })),
          }),
        },
      ];
      for (const [index, exchange] of input.exchanges.entries()) {
        const call = toolCallSchema.parse(exchange.call);
        const previous = turns[index];
        if (!previous || JSON.stringify(call) !== JSON.stringify(previous.call))
          throw new ModelProviderError("configuration");
        requestInput.push(...previous.output);
        requestInput.push({
          type: "function_call_output",
          call_id: previous.callId,
          output: JSON.stringify(exchange.result),
        });
      }
      const shared = {
        model: settings.model,
        instructions: providerInstructions,
        input: requestInput,
        tools: responseTools,
        parallel_tool_calls: false,
        reasoning: { effort: "minimal" },
        text: { format: responseFormat },
      };
      const reservation = options.ledger.reserve(
        candidateId,
        fingerprint,
        cost(settings.maxInputTokens, settings.maxOutputTokens, settings),
      );
      // Count the complete request, including schema/tool/history overhead. A
      // failed/unknown attempt retains the reservation conservatively after crash.
      const countRaw = await post("/responses/input_tokens", shared, signal);
      const countResult = z.object({ input_tokens: tokens }).safeParse(countRaw);
      if (!countResult.success) throw new ModelProviderError("invalid_response");
      if (countResult.data.input_tokens > settings.maxInputTokens) {
        // No inference was submitted. Keep the count request against the call cap.
        options.ledger.settle(reservation, 0);
        throw new ModelProviderError("input_limit");
      }
      const raw = await post(
        "/responses",
        {
          ...shared,
          max_output_tokens: settings.maxOutputTokens,
          service_tier: "default",
          store: false,
          truncation: "disabled",
          include: ["reasoning.encrypted_content"],
        },
        signal,
      );
      // Cancellation may be ignored by a custom transport. Account for known
      // usage below, but never attach its state to a later customer turn.
      const envelope = z
        .object({
          model: z.string().min(1),
          status: z.string(),
          usage: usageSchema,
          output: z.array(z.unknown()).max(20),
        })
        .safeParse(raw);
      if (!envelope.success) {
        options.ledger.halt();
        throw new ModelProviderError("invalid_response");
      }
      const { usage: billed } = envelope.data;
      if (
        billed.input_tokens > settings.maxInputTokens ||
        billed.output_tokens > settings.maxOutputTokens ||
        billed.total_tokens !== billed.input_tokens + billed.output_tokens ||
        !(
          envelope.data.model === settings.model ||
          envelope.data.model.startsWith(`${settings.model}-`)
        )
      ) {
        options.ledger.halt();
        throw new ModelProviderError("usage_mismatch");
      }
      const chargedMicroUsd = cost(billed.input_tokens, billed.output_tokens, settings);
      options.ledger.settle(reservation, chargedMicroUsd);
      usage.push({
        model: envelope.data.model,
        inputTokens: billed.input_tokens,
        outputTokens: billed.output_tokens,
        chargedMicroUsd,
      });
      if (signal.aborted || activeGeneration !== generation)
        throw new ModelProviderError("incomplete");
      if (envelope.data.status !== "completed") throw new ModelProviderError("incomplete");
      const parsedOutput = z.array(outputItemSchema).safeParse(envelope.data.output);
      if (!parsedOutput.success) throw new ModelProviderError("invalid_response");
      const items = parsedOutput.data;
      // Meta can emit a tagged preamble before a tool call. It is replay state,
      // never a customer proposal, and must retain its phase on the next request.
      const actionable = items.filter(
        (item) =>
          item.type !== "reasoning" && !(item.type === "message" && item.phase === "commentary"),
      );
      if (actionable.length !== 1) throw new ModelProviderError("invalid_response");
      if (
        items.some(
          (item) => item.type === "message" && item.content.some((part) => part.type === "refusal"),
        )
      )
        throw new ModelProviderError("refusal");
      const item = actionable[0];
      if (item?.type === "function_call") {
        let candidate: unknown;
        try {
          candidate = {
            kind: "tool",
            name: item.name,
            arguments: JSON.parse(item.arguments),
          };
          const call = toolCallSchema.parse(candidate);
          const replay = items.map((output) =>
            output.type === "reasoning"
              ? {
                  type: output.type,
                  ...(output.id ? { id: output.id } : {}),
                  summary: [],
                  encrypted_content: output.encrypted_content,
                }
              : output.type === "message"
                ? {
                    type: output.type,
                    role: output.role,
                    phase: output.phase,
                    content: output.content,
                  }
                : {
                    type: output.type,
                    call_id: output.call_id,
                    name: output.name,
                    arguments: output.arguments,
                  },
          );
          turns.push({ output: replay, call, callId: item.call_id });
          return call;
        } catch {
          throw new ModelProviderError("invalid_response", captureModelReviewOutput(candidate));
        }
      }
      if (item?.type !== "message") throw new ModelProviderError("invalid_response");
      if (item.content.length !== 1 || item.content[0]?.type !== "output_text")
        throw new ModelProviderError("invalid_response");
      let candidate: unknown;
      try {
        const decoded: unknown = JSON.parse(item.content[0].text);
        candidate = {
          kind: "final",
          proposal:
            decoded && typeof decoded === "object" ? Reflect.get(decoded, "proposal") : undefined,
        };
        return { kind: "final", proposal: parseProviderProposal(decoded) };
      } catch {
        throw new ModelProviderError("invalid_response", captureModelReviewOutput(candidate));
      }
    },
  };
}
