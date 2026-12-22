import { z } from "zod";

export const languageSchema = z.enum(["bn", "en", "bn-Latn"]);
const opaqueId = z.string().min(1).max(200);
const minorUnits = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const productSchema = z.strictObject({
  id: opaqueId,
  name: z.string().min(1).max(300),
  sellingMode: z.literal("ready_stock"),
  currency: z.literal("BDT"),
  variants: z
    .array(
      z.strictObject({
        id: opaqueId,
        // Null means the catalog defines no color option, not an inferred color.
        color: z.string().min(1).max(80).nullable(),
        size: z.string().min(1).max(80),
        priceMinor: minorUnits,
        availableStock: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      }),
    )
    .min(1)
    .max(40)
    .refine(
      (variants) => new Set(variants.map((variant) => variant.id)).size === variants.length,
      "Duplicate variant identifiers",
    ),
});

export const catalogSearchSchema = z
  .array(
    z.strictObject({
      id: opaqueId,
      name: z.string().min(1).max(300),
    }),
  )
  .max(10);

export const claimSchema = z.strictObject({
  productId: opaqueId,
  variantId: opaqueId,
  currency: z.literal("BDT"),
  priceMinor: minorUnits,
  availableStock: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

const text = z.string().trim().min(1).max(1500);
export const proposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("greeting"), text }),
  z.strictObject({
    kind: z.literal("catalog"),
    text,
    productIds: z
      .array(opaqueId)
      .max(5)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate catalog products"),
  }),
  z.strictObject({ kind: z.literal("answer"), text, claims: z.array(claimSchema).min(1).max(10) }),
  z.strictObject({
    kind: z.literal("clarify"),
    text,
    missing: z.enum(["product", "variant", "reference"]),
  }),
  z.strictObject({
    kind: z.literal("handoff"),
    text,
    reason: z.enum(["order_intent", "unsupported_request", "unverified_facts"]),
  }),
]);

export const toolCallSchema = z.discriminatedUnion("name", [
  z.strictObject({
    kind: z.literal("tool"),
    name: z.literal("searchReadyStockProducts"),
    arguments: z.strictObject({ query: z.string().trim().min(1).max(200) }),
  }),
  z.strictObject({
    kind: z.literal("tool"),
    name: z.literal("getReadyStockProduct"),
    arguments: z.strictObject({ productId: opaqueId }),
  }),
]);

export const modelStepSchema = z.union([
  toolCallSchema,
  z.strictObject({ kind: z.literal("final"), proposal: proposalSchema }),
]);

const messageSchema = z.strictObject({
  id: opaqueId,
  revision: z.number().int().positive(),
  role: z.enum(["customer", "staff", "agent"]),
  sentAt: z.number().int().nonnegative(),
  text: z.string().max(12000),
});

export const turnSchema = z.strictObject({
  merchantId: opaqueId,
  conversationId: opaqueId,
  customerId: opaqueId,
  revision: z.number().int().nonnegative(),
  controlRevision: z.number().int().nonnegative(),
  mode: z.enum(["ai", "human"]),
  connectionEnabled: z.boolean(),
  language: languageSchema,
  lastCustomerMessageAt: z.number().int().nonnegative(),
  finalReceivedAt: z.number().int().nonnegative(),
  currentMessageIds: z.array(opaqueId).min(1).max(200),
  messages: z.array(messageSchema).min(1).max(200),
});

export type Language = z.infer<typeof languageSchema>;
export type Product = z.infer<typeof productSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
export type ToolCall = z.infer<typeof toolCallSchema>;
export type Turn = z.infer<typeof turnSchema>;
export type ToolExchange = {
  call: ToolCall;
  result: Product | z.infer<typeof catalogSearchSchema>;
};
export type BlockedReason =
  | "human_control"
  | "superseded"
  | "access_revoked"
  | "window_expired"
  | "invalid_timestamp"
  | "cancelled";
export type FailureReason =
  | "invalid_model_output"
  | "ungrounded_claim"
  | "invalid_tool_result"
  | "catalog_unavailable"
  | "model_unavailable"
  | "budget_exhausted"
  | "deadline"
  | "context_overflow";
export type Response = Proposal | { kind: "handoff"; text: string; reason: FailureReason };
export type ToolTrace = {
  name: ToolCall["name"];
  attempt: number;
  outcome: "success" | "timeout" | "unavailable" | "invalid";
};
export type RunMetrics = { modelCalls: number; toolAttempts: number; trace: ToolTrace[] };
export type ResponseRunEvent = {
  operation: "model" | "catalog" | "verification" | "preparation";
  attempt: number;
  tool?: ToolCall["name"];
  outcome: "success" | "error";
  durationMs: number;
  failure?: FailureReason | BlockedReason | "unverified_facts" | "read_timeout";
};

export function emitResponseRunEvent<T extends ResponseRunEvent>(
  observer: ((event: T) => void) | undefined,
  event: T,
) {
  // Diagnostics are best-effort observations, never dispatch authority. A broken
  // sink must not turn verified facts into a handoff or mask the primary fault.
  // Observe rejected async callbacks too; never forward raw sink error details.
  try {
    void Promise.resolve(observer?.(event)).catch(() => {});
  } catch {
    // The operation's outcome remains authoritative when an observer throws.
  }
}

// Adapters classify execution faults without making the runner depend on their
// provider transport or SQLite implementation. No provider payload is retained.
export class ModelExecutionError extends Error {
  constructor(
    readonly failure: "budget_exhausted" | "model_unavailable",
    message: string = failure,
  ) {
    super(message);
  }
}
export type RunContext = Pick<
  Turn,
  "merchantId" | "conversationId" | "customerId" | "revision" | "controlRevision"
>;
export type RunResult = { context: RunContext } & (
  | { status: "ready"; proposal: Response; metrics: RunMetrics; failure?: FailureReason }
  | { status: "blocked"; reason: BlockedReason; metrics: RunMetrics }
);

export interface ResponseModel {
  complete(
    input: {
      language: Language;
      messages: Turn["messages"];
      contextTruncated: boolean;
      exchanges: ToolExchange[];
    },
    options: { signal: AbortSignal },
  ): Promise<unknown>;
}

// The composition root binds this reader to one trusted merchant. Model arguments
// cannot select an adapter, merchant, customer, credential or network destination.
export interface ReadyStockCatalog {
  search(query: string, options: { signal: AbortSignal }): Promise<unknown>;
  getProduct(productId: string, options: { signal: AbortSignal }): Promise<unknown>;
}

export interface Clock {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  schedule(callback, delayMs) {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};

export class CatalogReadError extends Error {
  constructor(readonly transient: boolean) {
    super("Catalog read failed");
  }
}
