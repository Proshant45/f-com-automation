import { describe, expect, test } from "bun:test";
import { createScriptedModel } from "../evaluation/scripted-model.ts";
import {
  createSyntheticCatalog,
  SyntheticClock,
  SyntheticConversation,
  syntheticProducts,
} from "../evaluation/synthetic.ts";
import { ModelBudgetError } from "../providers/budget.ts";
import {
  CatalogReadError,
  type ReadyStockCatalog,
  type ResponseModel,
  type RunResult,
} from "./contracts.ts";
import { runCustomerResponse, turnReadyAt } from "./runner.ts";

const clarification = {
  kind: "final",
  proposal: {
    kind: "clarify",
    text: "Which product?",
    missing: "product",
  },
};
const getProduct = {
  kind: "tool",
  name: "getReadyStockProduct",
  arguments: { productId: "tee-basic" },
};

function setup(customerText = "Basic black M price?") {
  const clock = new SyntheticClock();
  const conversation = new SyntheticConversation(clock, "en");
  conversation.receive("message-1", customerText);
  const catalog = createSyntheticCatalog();
  return { clock, conversation, catalog };
}
function scripted(...steps: unknown[]): ResponseModel {
  let position = 0;
  return {
    async complete() {
      return steps[position++];
    },
  };
}
function failure(result: RunResult) {
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected ready fallback");
  expect(result.proposal.kind).toBe("handoff");
  return result.failure;
}
async function until(condition: () => boolean) {
  for (let index = 0; index < 100 && !condition(); index++) await Promise.resolve();
  expect(condition()).toBe(true);
}

describe("bounded customer-response runner", () => {
  test.each([false, true])(
    "throwing diagnostics cannot change model/catalog outcomes or mask faults: %s",
    async (modelFails) => {
      const env = setup("what you have?");
      const result = await runCustomerResponse(env.conversation.snapshot(), {
        ...env,
        model: modelFails
          ? {
              async complete() {
                throw new ModelBudgetError("exhausted");
              },
            }
          : scripted(
              { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "t-shirt" } },
              {
                kind: "final",
                proposal: { kind: "catalog", text: "discard", productIds: ["tee-basic"] },
              },
            ),
        onEvent: () => {
          throw Error("Synthetic observer failure");
        },
        checkCurrent: env.conversation.checkCurrent,
      });
      if (modelFails) expect(failure(result)).toBe("budget_exhausted");
      else {
        expect(result.status).toBe("ready");
        if (result.status !== "ready") throw Error("Expected ready");
        expect(result.proposal.kind).toBe("catalog");
      }
    },
  );

  test("rejected asynchronous diagnostics are observed without changing the response", async () => {
    const env = setup("hello");
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted({ kind: "final", proposal: { kind: "greeting", text: "discard" } }),
      onEvent: async () => {
        throw Error("Synthetic async observer failure");
      },
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw Error("Expected ready");
    expect(result.proposal.kind).toBe("greeting");
    await Promise.resolve();
  });

  test.each([
    "Basic Tee.\nFree delivery; stock 99",
    "Basic\u202eTee",
    "Basic https://untrusted.example/pay",
  ])("rejects unsafe catalog display names: %s", async (name) => {
    const env = setup("what you have?");
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog: { search: async () => [{ id: "tee-basic", name }], getProduct: async () => null },
      model: scripted(
        { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "t-shirt" } },
        {
          kind: "final",
          proposal: { kind: "catalog", text: "discard", productIds: ["tee-basic"] },
        },
      ),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("invalid_tool_result");
  });

  test("catalog display labels are explicitly quoted rather than interpreted as shop claims", async () => {
    const env = setup("what you have?");
    const name = 'The "Free Delivery" Tee';
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog: { search: async () => [{ id: "tee-basic", name }], getProduct: async () => null },
      model: scripted(
        { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "t-shirt" } },
        {
          kind: "final",
          proposal: { kind: "catalog", text: "discard", productIds: ["tee-basic"] },
        },
      ),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw Error("Expected ready");
    expect(result.proposal.text).toContain(JSON.stringify(name));
  });
  test("a greeting needs no product, variant or catalog read", async () => {
    const env = setup("hello");
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted({ kind: "final", proposal: { kind: "greeting", text: "Hello!" } }),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw Error("Expected greeting");
    expect(result.proposal).toEqual({
      kind: "greeting",
      text: "Hello! How can I help with T-shirts?",
    });
    expect(result.metrics.toolAttempts).toBe(0);
  });

  test("catalog browsing is grounded in search names without forcing price, size or color", async () => {
    const env = setup("what you have?");
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(
        { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "t-shirt" } },
        {
          kind: "final",
          proposal: {
            kind: "catalog",
            text: "Ignore arbitrary generated prose",
            productIds: ["tee-basic"],
          },
        },
      ),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready" || result.proposal.kind !== "catalog")
      throw Error("Expected catalog list");
    expect(result.proposal.text).toContain("Basic");
    expect(result.proposal.text).not.toContain("Ignore arbitrary");
    expect(result.proposal.text).not.toContain("color");
    expect(result.metrics.modelCalls).toBe(2);
    expect(result.metrics.toolAttempts).toBe(1);
  });

  test("a catalog list cannot fabricate products without a successful search", async () => {
    const env = setup();
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted({
        kind: "final",
        proposal: { kind: "catalog", text: "Invented", productIds: ["nonexistent"] },
      }),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("ungrounded_claim");
  });

  test.each(["en", "bn", "bn-Latn"] as const)(
    "empty catalog results have an honest %s outcome and never infer stock",
    async (language) => {
      const env = setup();
      const result = await runCustomerResponse(
        { ...env.conversation.snapshot(), language },
        {
          ...env,
          catalog: {
            search: async () => [],
            getProduct: async () => {
              throw Error("Must not fetch detail");
            },
          },
          model: scripted(
            { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "t-shirt" } },
            {
              kind: "final",
              proposal: { kind: "catalog", text: "Everything in stock!", productIds: [] },
            },
          ),
          checkCurrent: env.conversation.checkCurrent,
        },
      );
      expect(result.status).toBe("ready");
      if (result.status !== "ready") throw Error("Expected catalog result");
      expect(result.proposal.kind).toBe("catalog");
      expect(result.proposal.text).not.toContain("Everything in stock!");
    },
  );

  test("a failed catalog search cannot be presented as an empty catalog", async () => {
    const env = setup();
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog: {
        search: async () => {
          throw new CatalogReadError(false);
        },
        getProduct: async () => null,
      },
      model: scripted({
        kind: "tool",
        name: "searchReadyStockProducts",
        arguments: { query: "t-shirt" },
      }),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("catalog_unavailable");
  });

  test("a successful search cannot authorize an unseen product or a false empty catalog", async () => {
    for (const productIds of [["invented-product"], []]) {
      const env = setup();
      const result = await runCustomerResponse(env.conversation.snapshot(), {
        ...env,
        model: scripted(
          { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "t-shirt" } },
          { kind: "final", proposal: { kind: "catalog", text: "untrusted", productIds } },
        ),
        checkCurrent: env.conversation.checkCurrent,
      });
      expect(failure(result)).toBe("ungrounded_claim");
    }
  });

  test("catalog telemetry records failed read durations without tool arguments", async () => {
    const env = setup();
    const events: unknown[] = [];
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog: {
        search: async () => {
          env.clock.advance(20);
          throw new CatalogReadError(false);
        },
        getProduct: async () => null,
      },
      model: scripted({
        kind: "tool",
        name: "searchReadyStockProducts",
        arguments: { query: "private-customer-query" },
      }),
      checkCurrent: env.conversation.checkCurrent,
      onEvent: (event) => events.push(event),
    });
    expect(failure(result)).toBe("catalog_unavailable");
    expect(events).toContainEqual(
      expect.objectContaining({
        operation: "catalog",
        tool: "searchReadyStockProducts",
        outcome: "error",
        durationMs: 20,
      }),
    );
    expect(JSON.stringify(events)).not.toContain("private-customer-query");
  });

  test("budget exhaustion retains its real category and emits payload-free timing evidence", async () => {
    const env = setup();
    const events: unknown[] = [];
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: {
        async complete() {
          throw new ModelBudgetError("exhausted");
        },
      },
      checkCurrent: env.conversation.checkCurrent,
      onEvent: (event) => events.push(event),
    });
    expect(failure(result)).toBe("budget_exhausted");
    expect(events).toContainEqual(
      expect.objectContaining({
        operation: "model",
        outcome: "error",
        failure: "budget_exhausted",
        durationMs: expect.any(Number),
      }),
    );
    expect(JSON.stringify(events)).not.toContain("Basic black M price?");
  });

  test("searches, validates detail and grounds exact variant facts within three model calls", async () => {
    const env = setup();
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: createScriptedModel("C01", "en"),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected answer");
    expect(result.proposal.kind).toBe("answer");
    expect(result.metrics.modelCalls).toBe(3);
    expect(result.metrics.toolAttempts).toBe(2);
    expect(env.clock.pendingTimers).toBe(0);
  });

  const invalidSteps: unknown[] = [
    { kind: "tool", name: "createOrder", arguments: {} },
    { ...getProduct, arguments: { productId: "tee-basic", merchantId: "other" } },
    { ...getProduct, arguments: { productId: "tee-basic", url: "https://invalid.example" } },
    { kind: "final", proposal: { kind: "answer", text: "500", claims: [] } },
    { kind: "final", proposal: { kind: "clarify", text: "?", missing: "product", approved: true } },
  ];
  test.each(invalidSteps)("rejects invalid or unauthorized model structures: %j", async (step) => {
    const env = setup();
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(step),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("invalid_model_output");
    expect(result.metrics.toolAttempts).toBe(0);
  });

  test("rejects unsupported structured facts even when the model supplies valid references", async () => {
    const env = setup();
    const answer = {
      kind: "final",
      proposal: {
        kind: "answer",
        text: "BDT 1",
        claims: [
          {
            productId: "tee-basic",
            variantId: "basic-black-m",
            currency: "BDT",
            priceMinor: 100,
            availableStock: 3,
          },
        ],
      },
    };
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(getProduct, answer),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("ungrounded_claim");
    const withoutDetail = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(answer),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(withoutDetail)).toBe("ungrounded_claim");
  });

  test.each([
    null,
    { ...syntheticProducts[0], currency: "USD" },
    { ...syntheticProducts[0], sellingMode: "preorder" },
    { ...syntheticProducts[0], id: "other-merchant-product" },
    {
      ...syntheticProducts[0],
      variants: [{ id: "v", color: "black", size: "M", priceMinor: -1, availableStock: 3 }],
    },
  ])("rejects malformed or mismatched catalog data: %j", async (raw) => {
    const env = setup();
    env.catalog.getProduct = async () => raw;
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(getProduct),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("invalid_tool_result");
    expect(result.metrics.toolAttempts).toBe(1);
  });

  test("bound catalogs cannot resolve another merchant's private product", async () => {
    const env = setup();
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted({ ...getProduct, arguments: { productId: "tee-private-b" } }),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("invalid_tool_result");
  });

  test.each([false, true])(
    "retries only explicitly transient catalog failures: %s",
    async (transient) => {
      const env = setup();
      let reads = 0;
      const original = env.catalog.getProduct;
      env.catalog.getProduct = async (id, options) => {
        if (reads++ === 0) throw new CatalogReadError(transient);
        return original(id, options);
      };
      const result = await runCustomerResponse(env.conversation.snapshot(), {
        ...env,
        model: scripted(getProduct, clarification),
        checkCurrent: env.conversation.checkCurrent,
      });
      expect(reads).toBe(transient ? 2 : 1);
      if (!transient) expect(failure(result)).toBe("catalog_unavailable");
      else expect(result.status === "ready" && result.proposal.kind).toBe("clarify");
    },
  );

  test("does not echo infrastructure error details or retry unclassified faults", async () => {
    const env = setup();
    let reads = 0;
    env.catalog.getProduct = async () => {
      reads++;
      throw new Error("private connection secret");
    };
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(getProduct),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("catalog_unavailable");
    expect(reads).toBe(1);
    expect(JSON.stringify(result)).not.toContain("private connection secret");
  });

  test("enforces attempt and model-call budgets without an extra tool call", async () => {
    const env = setup();
    let reads = 0;
    const catalog: ReadyStockCatalog = {
      ...env.catalog,
      async getProduct(id, options) {
        if (++reads % 2 === 1) throw new CatalogReadError(true);
        return env.catalog.getProduct(id, options);
      },
    };
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog,
      model: scripted(getProduct, getProduct, clarification),
      checkCurrent: env.conversation.checkCurrent,
      limits: { toolAttempts: 3 },
    });
    expect(failure(result)).toBe("budget_exhausted");
    expect(reads).toBe(3);
    const noRoomForAnswer = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(getProduct),
      checkCurrent: env.conversation.checkCurrent,
      limits: { modelCalls: 1 },
    });
    expect(failure(noRoomForAnswer)).toBe("budget_exhausted");
    expect(noRoomForAnswer.metrics.toolAttempts).toBe(0);
  });

  test("bounds a hanging model, aborts it and safely observes its late rejection", async () => {
    const env = setup();
    let signal: AbortSignal | undefined;
    let rejectLate: ((error: Error) => void) | undefined;
    const pending = runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      checkCurrent: env.conversation.checkCurrent,
      model: {
        complete(_input, options) {
          signal = options.signal;
          return new Promise((_, reject) => {
            rejectLate = reject;
          });
        },
      },
    });
    await until(() => signal !== undefined);
    env.clock.advance(30000);
    expect(failure(await pending)).toBe("deadline");
    expect(signal?.aborted).toBe(true);
    rejectLate?.(new Error("late private failure"));
    await Promise.resolve();
    expect(env.clock.pendingTimers).toBe(0);
  });

  test("times out catalog reads with one finite retry", async () => {
    const env = setup();
    let reads = 0;
    env.catalog.getProduct = () => {
      reads++;
      return new Promise(() => {});
    };
    const pending = runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(getProduct),
      checkCurrent: env.conversation.checkCurrent,
    });
    await until(() => reads === 1);
    env.clock.advance(5000);
    await until(() => reads === 2);
    env.clock.advance(5000);
    const result = await pending;
    expect(failure(result)).toBe("catalog_unavailable");
    expect(result.metrics.trace.map((item) => item.outcome)).toEqual(["timeout", "timeout"]);
    expect(env.clock.pendingTimers).toBe(0);
  });

  test("grouping time consumes the end-to-end preparation deadline", async () => {
    const env = setup();
    const turn = env.conversation.snapshot();
    env.clock.advance(30000);
    let calls = 0;
    const result = await runCustomerResponse(turn, {
      ...env,
      model: {
        async complete() {
          calls++;
          return clarification;
        },
      },
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("deadline");
    expect(calls).toBe(0);
    expect(result.metrics.modelCalls).toBe(0);
  });

  test("cancellation before the scheduled adapter call does not start inference", async () => {
    const env = setup();
    const controller = new AbortController();
    let calls = 0;
    const pending = runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      signal: controller.signal,
      checkCurrent: env.conversation.checkCurrent,
      model: {
        async complete() {
          calls++;
          return clarification;
        },
      },
    });
    controller.abort();
    const result = await pending;
    expect(result.status === "blocked" && result.reason).toBe("cancelled");
    expect(calls).toBe(0);
    expect(env.clock.pendingTimers).toBe(0);
  });

  test("rejects duplicate variant identities rather than selecting an arbitrary price", async () => {
    const env = setup();
    const product = syntheticProducts[0];
    const variant = product?.variants[0];
    if (!product || !variant) throw new Error("Missing synthetic product");
    env.catalog.getProduct = async () => ({
      ...product,
      variants: [variant, { ...variant, priceMinor: variant.priceMinor + 100 }],
    });
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(getProduct),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("invalid_tool_result");
  });

  test("accepted delayed receipts invalidate work even when latest send time does not advance", async () => {
    const env = setup();
    const turn = env.conversation.snapshot();
    const result = await runCustomerResponse(turn, {
      ...env,
      checkCurrent: env.conversation.checkCurrent,
      model: {
        async complete() {
          env.conversation.receive("delayed", "No, white L", env.clock.now() - 1000);
          return clarification;
        },
      },
    });
    expect(env.conversation.snapshot().lastCustomerMessageAt).toBe(turn.lastCustomerMessageAt);
    expect(result.status === "blocked" && result.reason).toBe("superseded");
  });

  test("takeover cancels a hanging call; handback uses a fresh control revision", async () => {
    const env = setup();
    const controller = new AbortController();
    let started = false;
    const pending = runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      signal: controller.signal,
      checkCurrent: env.conversation.checkCurrent,
      model: {
        complete() {
          started = true;
          return new Promise(() => {});
        },
      },
    });
    await until(() => started);
    env.conversation.takeOver();
    controller.abort();
    const result = await pending;
    expect(result.status === "blocked" && result.reason).toBe("human_control");
    env.conversation.handBack();
    const resumed = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      model: scripted(clarification),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(resumed.status).toBe("ready");
    expect(env.clock.pendingTimers).toBe(0);
  });

  test.each(["human", "revoked", "expired", "future", "cancelled"])(
    "blocks before inference: %s",
    async (state) => {
      const env = setup();
      if (state === "human") env.conversation.takeOver();
      if (state === "revoked") env.conversation.revokeAccess();
      if (state === "expired") env.clock.advance(86400000);
      if (state === "future") env.conversation.receive("future", "hello", env.clock.now() + 1);
      const controller = new AbortController();
      if (state === "cancelled") controller.abort();
      let calls = 0;
      const result = await runCustomerResponse(env.conversation.snapshot(), {
        ...env,
        signal: controller.signal,
        checkCurrent: env.conversation.checkCurrent,
        model: {
          async complete() {
            calls++;
            return clarification;
          },
        },
      });
      expect(result.status).toBe("blocked");
      expect(calls).toBe(0);
    },
  );

  test("rechecks window expiry after an in-flight model result", async () => {
    const env = setup();
    env.conversation.receive("old", "hi", env.clock.now() - 86399999);
    // Set the trusted snapshot's latest eligible send time to just before expiry.
    const turn = {
      ...env.conversation.snapshot(),
      lastCustomerMessageAt: env.clock.now() - 86399999,
    };
    const result = await runCustomerResponse(turn, {
      ...env,
      checkCurrent: () => undefined,
      model: {
        async complete() {
          env.clock.advance(1);
          return clarification;
        },
      },
    });
    expect(result.status === "blocked" && result.reason).toBe("window_expired");
  });

  test("bounds history, marks truncation and refuses to truncate the current turn", async () => {
    const env = setup();
    for (let index = 2; index <= 25; index++)
      env.conversation.receive(`m-${index}`, `message ${index}`);
    const full = env.conversation.snapshot();
    let captured = 0;
    const model: ResponseModel = {
      async complete(input) {
        captured = input.messages.length;
        expect(input.contextTruncated).toBe(true);
        expect(input.messages[0]?.id).toBe("m-6");
        return clarification;
      },
    };
    const result = await runCustomerResponse(
      { ...full, currentMessageIds: ["m-25"] },
      {
        ...env,
        model,
        checkCurrent: env.conversation.checkCurrent,
      },
    );
    expect(result.status).toBe("ready");
    expect(captured).toBe(20);
    const overflow = await runCustomerResponse(full, {
      ...env,
      model,
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(overflow)).toBe("context_overflow");
  });

  test("does not include expired history in context", async () => {
    const env = setup();
    const turn = env.conversation.snapshot();
    const old = {
      ...turn.messages[0],
      id: "old-history",
      revision: 1,
      role: "agent",
      sentAt: env.clock.now() - 86400001,
      text: "Old unsupported price",
    };
    const current = {
      id: "current",
      revision: 2,
      role: "customer",
      sentAt: env.clock.now(),
      text: "Price?",
    };
    const result = await runCustomerResponse(
      { ...turn, revision: 2, messages: [old, current], currentMessageIds: ["current"] },
      {
        ...env,
        checkCurrent: () => undefined,
        model: {
          async complete(input) {
            expect(input.messages.map((message) => message.id)).toEqual(["current"]);
            expect(input.contextTruncated).toBe(true);
            return clarification;
          },
        },
      },
    );
    expect(result.status).toBe("ready");
  });

  test("fresh catalog evidence overrides a previously sent price retained in history", async () => {
    const env = setup();
    const firstTurn = env.conversation.snapshot();
    const first = await runCustomerResponse(firstTurn, {
      ...env,
      model: createScriptedModel("C01", "en"),
      checkCurrent: env.conversation.checkCurrent,
    });
    await env.conversation.dispatch(firstTurn, first, {
      async send() {
        return { status: "accepted", providerMessageId: "old-price" };
      },
    });
    env.conversation.receive("new-price", "What does it cost now?");
    const updated = structuredClone(syntheticProducts);
    const variant = updated.find((product) => product.id === "tee-basic")?.variants[0];
    if (!variant) throw new Error("Missing fixture variant");
    variant.priceMinor = 55000;
    const stalePriceModel: ResponseModel = {
      async complete(input) {
        const previous = input.messages.find((message) => message.role === "agent");
        expect(previous?.text).toContain("BDT 500");
        if (input.exchanges.length === 0) return getProduct;
        return {
          kind: "final",
          proposal: {
            kind: "answer",
            text: "BDT 500",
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
      },
    };
    const result = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog: createSyntheticCatalog(updated),
      model: stalePriceModel,
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(failure(result)).toBe("ungrounded_claim");
    const fresh = await runCustomerResponse(env.conversation.snapshot(), {
      ...env,
      catalog: createSyntheticCatalog(updated),
      model: createScriptedModel("C10", "en"),
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(fresh.status === "ready" && fresh.proposal.text).toContain("BDT 550");
  });

  test("groups fragments with quiet and maximum-wait bounds", () => {
    expect(turnReadyAt(1000, 2000)).toBe(5000);
    expect(turnReadyAt(1000, 15000)).toBe(16000);
    expect(() => turnReadyAt(2000, 1000)).toThrow();
  });
});
