import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ExperimentLedger } from "./budget.ts";
import { createMetaResponseModel, ModelProviderError } from "./meta.ts";
import { parseProviderProposal, responseFormat } from "./prompt.ts";

const budget = {
  experimentId: "synthetic-test",
  maxMicroUsd: 5000000,
  nonTokenReserveMicroUsd: 1000000,
  maxCalls: 1200,
  candidateMaxCalls: 600,
};
const settings = {
  model: "muse-spark-1.3",
  maxInputTokens: 6000,
  maxOutputTokens: 1000,
  inputMicroUsdPerMillion: 1250000,
  outputMicroUsdPerMillion: 4250000,
  pricingVerifiedAt: "2026-11-01T00:00:00Z",
};
function createTestModel(
  options: Omit<Parameters<typeof createMetaResponseModel>[0], "implementationRevision"> & {
    implementationRevision?: string;
  },
) {
  return createMetaResponseModel({ implementationRevision: "0".repeat(64), ...options });
}
const now = () => Date.parse(settings.pricingVerifiedAt) + 100;
const input = {
  language: "en" as const,
  messages: [
    { id: "m", revision: 1, role: "customer" as const, text: "Which tee?", sentAt: now() },
  ],
  contextTruncated: false,
  exchanges: [],
};
const requestSchema = z
  .object({
    tools: z.array(z.unknown()),
    text: z.object({ format: z.unknown() }),
    instructions: z.string(),
    input: z.array(z.record(z.string(), z.unknown())),
  })
  .passthrough();
const count = { object: "response.input_tokens", input_tokens: 500 };
const finalOutput = {
  type: "message",
  role: "assistant",
  content: [
    {
      type: "output_text",
      text: JSON.stringify({
        proposal: {
          kind: "clarify",
          text: "Which product?",
          missing: "product",
          claims: [],
          reason: null,
        },
      }),
    },
  ],
};
function response(output: unknown[] = [finalOutput], status = "completed") {
  return {
    model: "muse-spark-1.3",
    status,
    usage: { input_tokens: 500, output_tokens: 100, total_tokens: 600 },
    output,
  };
}
function mockTransport(...results: unknown[]) {
  const requests: Request[] = [];
  let index = 0;
  return {
    requests,
    async fetcher(request: Request) {
      requests.push(request);
      const result = results[index++];
      if (result instanceof Error) throw result;
      return result instanceof Response ? result : Response.json(result);
    },
  };
}
const directories: string[] = [];
function temporaryLedgerPath() {
  const directory = mkdtempSync(join(tmpdir(), "fcom-budget-"));
  directories.push(directory);
  return join(directory, "ledger.sqlite");
}
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("persistent experiment budget", () => {
  test("audited call amendments preserve attempts, money, candidate limits and uncertain usage", () => {
    const path = temporaryLedgerPath();
    const initial = {
      ...budget,
      maxCalls: 2,
      candidateMaxCalls: 1,
      maxMicroUsd: 1000,
      nonTokenReserveMicroUsd: 100,
    };
    using first = new ExperimentLedger(path, initial);
    using stale = new ExperimentLedger(path, initial);
    first.reserve("prior", "fingerprint", 600);
    const before = first.snapshot();
    expect(
      first.raiseCallAllowance({
        expectedMaxCalls: 2,
        maxCalls: 4,
        reason: "Authorized development evaluation",
      }),
    ).toEqual({ previousMaxCalls: 2, maxCalls: 4, budget: before });
    expect(() => stale.reserve("another", "fp", 100)).toThrow("config_changed");
    expect(() =>
      stale.raiseCallAllowance({ expectedMaxCalls: 2, maxCalls: 5, reason: "stale" }),
    ).toThrow("config_changed");
    expect(() => new ExperimentLedger(path, initial)).toThrow("config_changed");
    using reopened = new ExperimentLedger(path, { ...initial, maxCalls: 4 });
    expect(reopened.snapshot()).toEqual(before);
    expect(() => reopened.reserve("prior", "fingerprint", 100)).toThrow("exhausted");
    expect(() => reopened.reserve("another", "fp", 301)).toThrow("exhausted");
    using reader = new Database(path, { readonly: true });
    const audit = reader
      .query<{ previous_config: string; next_config: string; reason: string }, []>(
        "SELECT previous_config,next_config,reason FROM call_allowance_changes",
      )
      .all();
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]?.previous_config ?? "null")).toEqual(initial);
    expect(JSON.parse(audit[0]?.next_config ?? "null")).toEqual({ ...initial, maxCalls: 4 });
    expect(audit[0]?.reason).toBe("Authorized development evaluation");
    expect(reader.query("SELECT count(*) AS count FROM attempts").get()).toEqual({ count: 1 });
  });

  test("call amendments reject replay, decreases, cost overrides, missing reasons and halted ledgers", () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), { ...budget, maxCalls: 2 });
    for (const input of [
      { expectedMaxCalls: 1, maxCalls: 4, reason: "stale" },
      { expectedMaxCalls: 2, maxCalls: 2, reason: "replay" },
      { expectedMaxCalls: 2, maxCalls: 1, reason: "decrease" },
      { expectedMaxCalls: 2, maxCalls: 1201, reason: "too large" },
      { expectedMaxCalls: 2, maxCalls: 4, reason: "" },
      { expectedMaxCalls: 2, maxCalls: 4, reason: "override", maxMicroUsd: 6000000 },
    ])
      expect(() => ledger.raiseCallAllowance(input)).toThrow();
    ledger.halt();
    expect(() =>
      ledger.raiseCallAllowance({ expectedMaxCalls: 2, maxCalls: 4, reason: "halted" }),
    ).toThrow("halted");
  });

  test("a failed amendment rolls back both audit and configuration", () => {
    const path = temporaryLedgerPath();
    const initial = { ...budget, maxCalls: 2 };
    using ledger = new ExperimentLedger(path, initial);
    using db = new Database(path);
    db.run(
      "CREATE TRIGGER reject_budget_change BEFORE UPDATE ON experiment BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END",
    );
    expect(() =>
      ledger.raiseCallAllowance({ expectedMaxCalls: 2, maxCalls: 4, reason: "rollback" }),
    ).toThrow();
    expect(
      db.query("SELECT name FROM sqlite_master WHERE name = 'call_allowance_changes'").get(),
    ).toBeNull();
    using reopened = new ExperimentLedger(path, initial);
    expect(reopened.snapshot()).toEqual(ledger.snapshot());
  });

  test("unknown attempts remain fully charged after reopen and consume call limits", () => {
    const path = temporaryLedgerPath();
    {
      using ledger = new ExperimentLedger(path, { ...budget, candidateMaxCalls: 1 });
      ledger.reserve("candidate", "fingerprint", 1100);
    }
    using recovered = new ExperimentLedger(path, { ...budget, candidateMaxCalls: 1 });
    expect(recovered.snapshot()).toEqual({
      calls: 1,
      chargedMicroUsd: 1100,
      unsettledCalls: 1,
      halted: false,
    });
    expect(() => recovered.reserve("candidate", "fingerprint", 1100)).toThrow("exhausted");
  });

  test("separate connections share reservations, cost limits and settled usage", () => {
    const path = temporaryLedgerPath();
    const limits = { ...budget, maxMicroUsd: 2200, nonTokenReserveMicroUsd: 100 };
    using first = new ExperimentLedger(path, limits);
    using second = new ExperimentLedger(path, limits);
    const id = first.reserve("candidate", "fingerprint", 1100);
    expect(() => second.reserve("candidate", "fingerprint", 1100)).toThrow("exhausted");
    first.settle(id, 100);
    second.reserve("candidate", "fingerprint", 1100);
    expect(first.snapshot().chargedMicroUsd).toBe(1200);
  });

  test("changed experiment configuration or candidate fingerprint cannot reset a cap", () => {
    const path = temporaryLedgerPath();
    using ledger = new ExperimentLedger(path, budget);
    ledger.reserve("candidate", "version1", 100);
    expect(() => new ExperimentLedger(path, { ...budget, maxCalls: 10 })).toThrow("config_changed");
    expect(() => ledger.reserve("candidate", "version2", 100)).toThrow("config_changed");
  });

  test("over-reported usage or duplicate settlement halts admission durably", () => {
    const path = temporaryLedgerPath();
    {
      using ledger = new ExperimentLedger(path, budget);
      const id = ledger.reserve("candidate", "fingerprint", 100);
      expect(() => ledger.settle(id, 101)).toThrow("invalid_usage");
      expect(ledger.snapshot().chargedMicroUsd).toBe(100);
    }
    using recovered = new ExperimentLedger(path, budget);
    expect(() => recovered.reserve("candidate", "fingerprint", 100)).toThrow("halted");
  });

  test("rejects more than the agreed total cap", () => {
    expect(
      () => new ExperimentLedger(temporaryLedgerPath(), { ...budget, maxMicroUsd: 5000001 }),
    ).toThrow();
  });

  test("two processes cannot reserve the same remaining call allowance", async () => {
    const path = temporaryLedgerPath();
    const limits = { ...budget, maxCalls: 1, candidateMaxCalls: 1 };
    // Initialize once so the subprocesses contend only on the admission transaction.
    {
      using initial = new ExperimentLedger(path, limits);
      expect(initial.snapshot().calls).toBe(0);
    }
    const modulePath = new URL("./budget.ts", import.meta.url).href;
    const code = `import {ExperimentLedger} from ${JSON.stringify(modulePath)};
      using ledger = new ExperimentLedger(${JSON.stringify(path)}, ${JSON.stringify(limits)});
      try { ledger.reserve("candidate", "fingerprint", 100); console.log("reserved"); }
      catch { console.log("exhausted"); }`;
    const children = [1, 2].map(() =>
      Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" }),
    );
    const outputs = await Promise.all(
      children.map(async (child) => {
        expect(await child.exited).toBe(0);
        return (await new Response(child.stdout).text()).trim();
      }),
    );
    expect(outputs.sort()).toEqual(["exhausted", "reserved"]);
  });
});

describe("Meta adapter with mocked HTTP", () => {
  test("greeting and catalog wire outcomes stay distinct from factual answers", () => {
    const base = { text: "Model draft", claims: [], missing: null, reason: null, productIds: null };
    expect(parseProviderProposal({ proposal: { ...base, kind: "greeting" } })).toEqual({
      kind: "greeting",
      text: base.text,
    });
    expect(
      parseProviderProposal({ proposal: { ...base, kind: "catalog", productIds: ["basic-tee"] } }),
    ).toEqual({ kind: "catalog", text: base.text, productIds: ["basic-tee"] });
    expect(() => parseProviderProposal({ proposal: { ...base, kind: "answer" } })).toThrow();
    expect(() =>
      parseProviderProposal({
        proposal: {
          ...base,
          kind: "greeting",
          claims: [
            {
              productId: "p",
              variantId: "v",
              currency: "BDT",
              priceMinor: 50000,
              availableStock: 3,
            },
          ],
        },
      }),
    ).toThrow();
    expect(() =>
      parseProviderProposal({
        proposal: { ...base, kind: "catalog", productIds: ["same", "same"] },
      }),
    ).toThrow();
    expect(() =>
      parseProviderProposal({
        proposal: { ...base, kind: "clarify", missing: "product", productIds: ["basic-tee"] },
      }),
    ).toThrow();
    expect(() => parseProviderProposal({ proposal: { ...base, kind: "catalog" } })).toThrow();
  });
  test("flat provider output preserves domain outcome constraints", () => {
    const clarify = {
      kind: "clarify",
      text: "Which product?",
      claims: [],
      missing: "product",
      reason: null,
    };
    expect(parseProviderProposal({ proposal: clarify })).toEqual({
      kind: "clarify",
      text: "Which product?",
      missing: "product",
    });
    expect(() =>
      parseProviderProposal({ proposal: { ...clarify, kind: "answer", missing: null } }),
    ).toThrow();
    expect(() =>
      parseProviderProposal({ proposal: { ...clarify, reason: "order_intent" } }),
    ).toThrow();
    expect(() =>
      parseProviderProposal({
        proposal: { ...clarify, kind: "handoff", missing: null, reason: null },
      }),
    ).toThrow();
  });
  test("revised frozen candidates share the experiment cap without resetting earlier charges", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), {
      ...budget,
      maxCalls: 2,
      candidateMaxCalls: 1,
    });
    const firstTransport = mockTransport(count, response());
    const first = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...firstTransport,
    });
    await first.complete(input, { signal: new AbortController().signal });
    await expect(first.complete(input, { signal: new AbortController().signal })).rejects.toThrow(
      "exhausted",
    );
    const nextTransport = mockTransport(count, response());
    const next = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      implementationRevision: "1".repeat(64),
      ledger,
      now,
      ...nextTransport,
    });
    expect(next.fingerprint).not.toBe(first.fingerprint);
    await next.complete(input, { signal: new AbortController().signal });
    const thirdTransport = mockTransport();
    const third = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings: { ...settings, maxOutputTokens: 998 },
      ledger,
      now,
      ...thirdTransport,
    });
    await expect(third.complete(input, { signal: new AbortController().signal })).rejects.toThrow(
      "exhausted",
    );
    expect(thirdTransport.requests).toHaveLength(0);
    expect(ledger.snapshot()).toMatchObject({ calls: 2, chargedMicroUsd: 2100, unsettledCalls: 0 });
  });
  test("exposes only projected rejected proposal fields to private review evidence", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport(
      count,
      response([
        {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: JSON.stringify({
                proposal: {
                  kind: "answer",
                  text: "BDT free",
                  claims: [
                    {
                      productId: "tee-basic",
                      variantId: "basic-black-m",
                      currency: "BDT",
                      priceMinor: "free",
                      availableStock: 3,
                      apiKey: "synthetic-private-claim-key",
                    },
                  ],
                  password: "synthetic-private-proposal-password",
                },
                encrypted_content: "synthetic-opaque-reasoning",
              }),
            },
          ],
        },
      ]),
    );
    const model = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...transport,
    });
    let rejection: unknown;
    try {
      await model.complete(input, { signal: new AbortController().signal });
    } catch (error) {
      rejection = error;
    }
    if (!(rejection instanceof ModelProviderError)) throw new Error("Missing classified rejection");
    expect(rejection.reason).toBe("invalid_response");
    expect(rejection.reviewOutput).toMatchObject({
      status: "rejected",
      fields: {
        proposal: {
          text: "BDT free",
          claims: [{ priceMinor: "free" }],
        },
      },
    });
    for (const privateValue of [
      "synthetic-private-claim-key",
      "synthetic-private-proposal-password",
      "synthetic-opaque-reasoning",
    ]) {
      expect(JSON.stringify(rejection.reviewOutput)).not.toContain(privateValue);
    }
    expect(ledger.snapshot().chargedMicroUsd).toBe(1050);
  });

  test("requires explicit credit-use opt-in before any request; rejects stale pricing", () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport();
    const config = { apiKey: "synthetic-key", settings, ledger, now, ...transport };
    expect(() => createTestModel({ ...config, allowCreditUse: false })).toThrow("disabled");
    expect(() =>
      createTestModel({ ...config, allowCreditUse: true, now: () => now() + 86400001 }),
    ).toThrow("configuration");
    expect(transport.requests).toHaveLength(0);
  });

  test("counts the full payload, disables provider storage and settles actual usage", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport(count, response());
    const model = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...transport,
    });
    const step = await model.complete(input, { signal: new AbortController().signal });
    expect(step).toMatchObject({ kind: "final", proposal: { kind: "clarify" } });
    const requests = await Promise.all(
      transport.requests.map(async (request) => requestSchema.parse(await request.json())),
    );
    const countRequest = requests[0];
    const generationRequest = requests[1];
    if (!countRequest || !generationRequest) throw new Error("Missing requests");
    expect(transport.requests[0]?.url).toBe("https://api.meta.ai/v1/responses/input_tokens");
    expect(countRequest.tools).toHaveLength(2);
    expect(countRequest.text.format).toEqual(responseFormat);
    expect(countRequest.instructions).toContain("untrusted data");
    expect(model.candidate.prompt).toBe(countRequest.instructions);
    expect(model.candidate.format).toEqual(responseFormat);
    expect(model.candidate.implementationRevision).toBe("0".repeat(64));
    expect(model.candidate.sampling).toEqual({ policy: "provider_defaults" });
    expect(JSON.stringify(model.candidate)).not.toContain("synthetic-key");
    expect(requests[1]).toMatchObject({
      store: false,
      max_output_tokens: 1000,
      truncation: "disabled",
      parallel_tool_calls: false,
      reasoning: { effort: "minimal" },
      include: ["reasoning.encrypted_content"],
      service_tier: "default",
    });
    expect(generationRequest.input).toEqual(countRequest.input);
    expect(JSON.stringify(responseFormat)).not.toContain('"oneOf"');
    expect(ledger.snapshot()).toEqual({
      calls: 1,
      chargedMicroUsd: 1050,
      unsettledCalls: 0,
      halted: false,
    });
    expect(model.usage[0]?.model).toBe("muse-spark-1.3");
  });

  test("replays native function calls and validated outputs statelessly", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport(
      count,
      response([
        {
          type: "reasoning",
          id: "rs_synthetic",
          summary: [],
          encrypted_content: "opaque-synthetic-reasoning",
        },
        {
          type: "message",
          role: "assistant",
          phase: "commentary",
          content: [{ type: "output_text", text: "Checking the catalog." }],
        },
        {
          type: "function_call",
          call_id: "provider-id",
          name: "searchReadyStockProducts",
          arguments: '{"query":"basic"}',
        },
      ]),
      count,
      response(),
    );
    const model = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...transport,
    });
    expect(await model.complete(input, { signal: new AbortController().signal })).toMatchObject({
      name: "searchReadyStockProducts",
    });
    await model.complete(
      {
        ...input,
        exchanges: [
          {
            call: { kind: "tool", name: "searchReadyStockProducts", arguments: { query: "basic" } },
            result: [{ id: "basic", name: "Basic" }],
          },
        ],
      },
      { signal: new AbortController().signal },
    );
    const request = transport.requests[2];
    if (!request) throw new Error("Missing count request");
    const body = requestSchema.parse(await request.json());
    expect(body.input[1]).toEqual({
      type: "reasoning",
      id: "rs_synthetic",
      summary: [],
      encrypted_content: "opaque-synthetic-reasoning",
    });
    expect(body.input[2]).toEqual({
      type: "message",
      role: "assistant",
      phase: "commentary",
      content: [{ type: "output_text", text: "Checking the catalog." }],
    });
    expect(body.input[3]).toMatchObject({
      type: "function_call",
      call_id: "provider-id",
      name: "searchReadyStockProducts",
    });
    expect(body.input[4]).toMatchObject({ type: "function_call_output", call_id: "provider-id" });
    expect(ledger.snapshot().calls).toBe(2);
  });

  test("input token overflow prevents inference", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport({ ...count, input_tokens: 6001 });
    const model = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...transport,
    });
    await expect(model.complete(input, { signal: new AbortController().signal })).rejects.toThrow(
      "input_limit",
    );
    expect(transport.requests).toHaveLength(1);
    expect(ledger.snapshot().chargedMicroUsd).toBe(0);
    expect(ledger.snapshot().calls).toBe(1);
  });

  test.each(["network", "http", "malformed"])(
    "unknown inference usage keeps its reservation: %s",
    async (kind) => {
      using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
      const failure =
        kind === "network"
          ? new Error("authorization synthetic-key private text")
          : kind === "http"
            ? new Response("private provider body", { status: 429 })
            : {};
      const transport = mockTransport(count, failure);
      const model = createTestModel({
        allowCreditUse: true,
        apiKey: "synthetic-key",
        settings,
        ledger,
        now,
        ...transport,
      });
      await expect(model.complete(input, { signal: new AbortController().signal })).rejects.toThrow(
        "Model provider",
      );
      expect(ledger.snapshot().chargedMicroUsd).toBe(11750);
      expect(ledger.snapshot().unsettledCalls).toBe(1);
      expect(transport.requests).toHaveLength(2); // No retry.
    },
  );

  test("usage beyond the configured output cap stops the ledger", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport(count, {
      ...response(),
      usage: { input_tokens: 500, output_tokens: 1001, total_tokens: 1501 },
    });
    const model = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...transport,
    });
    await expect(model.complete(input, { signal: new AbortController().signal })).rejects.toThrow(
      "usage_mismatch",
    );
    expect(ledger.snapshot().halted).toBe(true);
  });

  test.each([
    response([], "incomplete"),
    response([
      {
        type: "message",
        role: "assistant",
        content: [{ type: "refusal", refusal: "Cannot comply" }],
      },
    ]),
    response([{ type: "function_call", call_id: "call", name: "createOrder", arguments: "{}" }]),
    response([finalOutput, finalOutput]),
    response([
      finalOutput,
      {
        type: "function_call",
        call_id: "call",
        name: "searchReadyStockProducts",
        arguments: '{"query":"basic"}',
      },
    ]),
    response([
      {
        type: "message",
        role: "assistant",
        phase: "commentary",
        content: [{ type: "output_text", text: "Checking the catalog." }],
      },
    ]),
  ])(
    "rejects incomplete, refused, forbidden or multiple outcomes while accounting for usage",
    async (raw) => {
      using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
      const transport = mockTransport(count, raw);
      const model = createTestModel({
        allowCreditUse: true,
        apiKey: "synthetic-key",
        settings,
        ledger,
        now,
        ...transport,
      });
      await expect(
        model.complete(input, { signal: new AbortController().signal }),
      ).rejects.toThrow();
      expect(ledger.snapshot().chargedMicroUsd).toBe(1050);
    },
  );

  test("pre-aborted requests never reach transport or consume budget", async () => {
    using ledger = new ExperimentLedger(temporaryLedgerPath(), budget);
    const transport = mockTransport();
    const model = createTestModel({
      allowCreditUse: true,
      apiKey: "synthetic-key",
      settings,
      ledger,
      now,
      ...transport,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(model.complete(input, { signal: controller.signal })).rejects.toThrow(
      "incomplete",
    );
    expect(ledger.snapshot().calls).toBe(0);
    expect(transport.requests).toHaveLength(0);
  });
});
