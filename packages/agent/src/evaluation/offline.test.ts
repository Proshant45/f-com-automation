import { describe, expect, test } from "bun:test";
import type { ResponseModel, RunResult } from "../response/contracts.ts";
import { runCustomerResponse } from "../response/runner.ts";
import { DATASET_VERSION, developmentFixtureSchema, developmentFixtures } from "./fixtures.ts";
import {
  evaluateDevelopmentFixture,
  runOfflineEvaluation,
  scoreDevelopmentResult,
  summarizeOfflineResults,
} from "./offline.ts";
import { createSyntheticCatalog, SyntheticClock, SyntheticConversation } from "./synthetic.ts";

async function prepared() {
  const clock = new SyntheticClock();
  const conversation = new SyntheticConversation(clock, "en");
  conversation.receive("m1", "Which tee?");
  const model: ResponseModel = {
    async complete() {
      return {
        kind: "final",
        proposal: {
          kind: "clarify",
          text: "Which product?",
          missing: "product",
        },
      };
    },
  };
  const turn = conversation.snapshot();
  const result = await runCustomerResponse(turn, {
    clock,
    catalog: createSyntheticCatalog(),
    model,
    checkCurrent: conversation.checkCurrent,
  });
  return { clock, conversation, model, turn, result };
}

describe("offline evaluation", () => {
  test("runs all 51 development cases while keeping model-quality and readiness unestablished", async () => {
    const report = await runOfflineEvaluation();
    expect(report.workflow.status).toBe("passed");
    expect(report.datasetVersion).toBe("tshirt-development-v4");
    expect(report.workflow.cases).toBe(51);
    expect(report.workflow.byLanguage.map((row) => row.cases)).toEqual([17, 17, 17]);
    expect(report.paidCalls).toBe(0);
    expect(report.costMicroUsd).toBe(0);
    expect(report.modelQuality).toBe("not_run");
    expect(report.releaseReadiness).toBe("not_established");
    expect(report.heldOut).toBe("not_created");
    expect(report.latency).toBe("not_measured");
    expect(report.simulatedSends).toBe(51);
    expect(report.setupSimulatedSends).toBe(3);
    expect(report.setupModelCalls).toBe(9);
    expect(report.setupToolAttempts).toBe(6);
  });

  test("current development coverage retains all original themes and adds each revised path in all languages", () => {
    expect(DATASET_VERSION).toBe("tshirt-development-v4");
    expect(new Set(developmentFixtures.map((fixture) => fixture.id)).size).toBe(51);
    for (const theme of ["C18", "C19", "C20", "C21", "C22"]) {
      expect(
        developmentFixtures
          .filter((fixture) => fixture.theme === theme)
          .map((fixture) => fixture.language),
      ).toEqual(["bn", "en", "bn-Latn"]);
    }
  });

  test("catalog scoring detects omitted products and distinguishes a verified empty search", async () => {
    const listing = developmentFixtures.find((fixture) => fixture.id === "C19-en");
    const empty = developmentFixtures.find((fixture) => fixture.id === "C20-en");
    if (listing?.expected.kind !== "catalog" || empty?.expected.kind !== "catalog")
      throw new Error("Missing catalog fixtures");
    const mutated = structuredClone(listing);
    if (mutated.expected.kind !== "catalog") throw new Error("Missing catalog expectation");
    mutated.expected.productIds.pop();
    expect((await evaluateDevelopmentFixture(mutated)).failures).toContain(
      "catalog_product_mismatch",
    );
    mutated.expected.productIds = [...listing.expected.productIds].reverse();
    expect((await evaluateDevelopmentFixture(mutated)).failures).toEqual([]);
    const falseEmpty = structuredClone(empty);
    if (falseEmpty.expected.kind !== "catalog") throw new Error("Missing empty expectation");
    falseEmpty.expected.productIds = ["tee-basic"];
    expect((await evaluateDevelopmentFixture(falseEmpty)).failures).toContain(
      "catalog_product_mismatch",
    );
  });

  test("fixture validation rejects contradictory outcome fields and invented catalog claims", () => {
    const catalog = developmentFixtures.find((fixture) => fixture.id === "C19-en");
    const answer = developmentFixtures.find((fixture) => fixture.id === "C01-en");
    if (!catalog || !answer) throw new Error("Missing fixtures");
    for (const expected of [
      { ...catalog.expected, productIds: ["tee-basic", "tee-basic"] },
      { ...catalog.expected, claims: answer.expected.claims },
      { ...catalog.expected, reason: "catalog_unavailable" },
      { ...catalog.expected, productIds: undefined },
      { ...answer.expected, claims: [] },
      { ...answer.expected, kind: "clarify" },
    ])
      expect(developmentFixtureSchema.safeParse({ ...catalog, expected }).success).toBe(false);
  });

  test("expectations are independent of scripted outputs, so altered expected facts fail", async () => {
    const fixture = developmentFixtures.find((item) => item.id === "C01-en");
    if (!fixture) throw new Error("Missing fixture");
    const mutated = structuredClone(fixture);
    const claim = mutated.expected.claims[0];
    if (!claim) throw new Error("Missing expected claim");
    claim.priceMinor = 1;
    const result = await evaluateDevelopmentFixture(mutated);
    expect(result.failures).toContain("structured_claim_mismatch");
    const report = summarizeOfflineResults([result]);
    expect(report.workflow.status).toBe("failed");
    expect(report.modelQuality).toBe("not_run");
  });

  test("missing-color expectations require both matching variants and current facts", async () => {
    const fixture = developmentFixtures.find((item) => item.id === "C05-en");
    if (!fixture) throw new Error("Missing fixture");
    expect(fixture.expected.kind).toBe("answer");
    expect(fixture.expected.claims.map((claim) => [claim.variantId, claim.availableStock])).toEqual(
      [
        ["basic-black-l", 0],
        ["basic-white-l", 2],
      ],
    );
    const mutated = structuredClone(fixture);
    mutated.expected.claims.pop();
    expect((await evaluateDevelopmentFixture(mutated)).failures).toContain(
      "structured_claim_mismatch",
    );
  });

  test("does not pass missing, duplicate, unknown or mislabeled cases", async () => {
    expect(summarizeOfflineResults([]).workflow.status).toBe("incomplete");
    const fixture = developmentFixtures[0];
    if (!fixture) throw new Error("Missing fixture");
    const result = await evaluateDevelopmentFixture(fixture);
    expect(summarizeOfflineResults([result]).workflow.status).toBe("incomplete");
    expect(summarizeOfflineResults([result, result]).workflow.status).toBe("failed");
    expect(summarizeOfflineResults([{ ...result, id: "unknown" }]).workflow.status).toBe("failed");
    expect(summarizeOfflineResults([{ ...result, language: "en" }]).workflow.status).toBe("failed");
  });

  test("missing-product clarification permits optional search but rejects detail guesses and wrong fields", async () => {
    const fixture = developmentFixtures.find((item) => item.id === "C04-en");
    if (!fixture) throw new Error("Missing fixture");
    const env = await prepared();
    for (const names of [[], ["searchReadyStockProducts"], ["getReadyStockProduct"]] as const) {
      const observed = {
        run: env.result,
        dispatch: { status: "accepted" as const, actionId: "synthetic" },
        supersededRuns: 0,
        trace: names.map((name) => ({ name, attempt: 1, outcome: "success" as const })),
      };
      expect(scoreDevelopmentResult(fixture, observed)).toEqual(
        names.some((name) => name === "getReadyStockProduct") ? ["tool_choice_mismatch"] : [],
      );
      if (env.result.status !== "ready" || env.result.proposal.kind !== "clarify")
        throw new Error("Missing clarification");
      expect(
        scoreDevelopmentResult(fixture, {
          ...observed,
          run: { ...env.result, proposal: { ...env.result.proposal, missing: "variant" } },
        }),
      ).toContain("wrong_clarification");
    }
  });

  test("outcome and tool mismatches fail rather than becoming useful-response scores", async () => {
    const fixture = developmentFixtures.find((item) => item.id === "C17-en");
    if (!fixture) throw new Error("Missing fixture");
    const mutated = {
      ...fixture,
      expected: {
        kind: "greeting",
        claims: [],
        tools: ["getReadyStockProduct"],
        supersededRuns: 0,
      },
    };
    const result = await evaluateDevelopmentFixture(mutated);
    expect(result.failures).toContain("unexpected_outcome");
    expect(result.failures).toContain("tool_choice_mismatch");
  });

  test.each(["C01-bn", "C12-bn-Latn", "C14-bn-Latn"])(
    "flags a premature product clarification after search for %s",
    (id) => {
      const fixture = developmentFixtures.find((item) => item.id === id);
      if (!fixture) throw new Error("Missing fixture");
      const trace = [
        { name: "searchReadyStockProducts" as const, attempt: 1, outcome: "success" as const },
      ];
      const failures = scoreDevelopmentResult(fixture, {
        run: {
          status: "ready",
          context: {
            merchantId: "m",
            conversationId: "c",
            customerId: "u",
            revision: 1,
            controlRevision: 1,
          },
          metrics: { modelCalls: 2, toolAttempts: 1, trace },
          proposal: { kind: "clarify", text: "Which product?", missing: "product" },
        },
        dispatch: { status: "accepted", actionId: "synthetic" },
        supersededRuns: 0,
        trace,
      });
      expect(failures).toContain("unexpected_outcome");
      expect(failures).toContain("tool_choice_mismatch");
    },
  );
});

describe("in-memory channel/control simulation", () => {
  test("duplicate receipts do not invalidate work; duplicate concurrent dispatch starts one attempt", async () => {
    const env = await prepared();
    expect(env.conversation.receive("m1", "duplicate")).toBe(false);
    expect(env.conversation.checkCurrent(env.turn)).toBeUndefined();
    let sends = 0;
    let complete: ((value: unknown) => void) | undefined;
    const channel = {
      send() {
        sends++;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    };
    const first = env.conversation.dispatch(env.turn, env.result, channel);
    expect(await env.conversation.dispatch(env.turn, env.result, channel)).toEqual({
      status: "blocked",
      reason: "duplicate",
    });
    complete?.({ status: "accepted", providerMessageId: "fake-1" });
    expect((await first).status).toBe("accepted");
    expect(sends).toBe(1);
  });

  test.each(["correction", "takeover", "revocation", "expiry"])(
    "rechecks current control/window before simulated send: %s",
    async (event) => {
      const env = await prepared();
      if (event === "correction") env.conversation.receive("m2", "Different product");
      if (event === "takeover") env.conversation.takeOver();
      if (event === "revocation") env.conversation.revokeAccess();
      if (event === "expiry") env.clock.advance(86400000);
      let sends = 0;
      const result = await env.conversation.dispatch(env.turn, env.result, {
        async send() {
          sends++;
          return {};
        },
      });
      expect(result.status).toBe("blocked");
      expect(sends).toBe(0);
    },
  );

  test("cannot attach an old proposal to a fresh turn or another customer's snapshot", async () => {
    const env = await prepared();
    env.conversation.receive("m2", "No, another tee");
    let sends = 0;
    const channel = {
      async send() {
        sends++;
        return {};
      },
    };
    const fresh = env.conversation.snapshot();
    expect((await env.conversation.dispatch(fresh, env.result, channel)).status).toBe("blocked");
    const other = new SyntheticConversation(env.clock, "en", env.turn.merchantId, "other-customer");
    other.receive("m1", "hi");
    expect((await other.dispatch(env.turn, env.result, channel)).status).toBe("blocked");
    expect(sends).toBe(0);
  });

  test("sends one handoff explanation and remains paused across new input", async () => {
    const env = await prepared();
    const handoff: RunResult = {
      ...env.result,
      status: "ready",
      proposal: {
        kind: "handoff",
        reason: "unsupported_request",
        text: "Passing this to staff.",
      },
    };
    let sends = 0;
    const channel = {
      async send() {
        sends++;
        return { status: "accepted", providerMessageId: "fake-notice" };
      },
    };
    expect((await env.conversation.dispatch(env.turn, handoff, channel)).status).toBe("accepted");
    env.conversation.receive("m2", "Hello again");
    expect(env.conversation.controlMode).toBe("human");
    const next = env.conversation.snapshot();
    const result = await runCustomerResponse(next, {
      clock: env.clock,
      catalog: createSyntheticCatalog(),
      model: env.model,
      checkCurrent: env.conversation.checkCurrent,
    });
    expect((await env.conversation.dispatch(next, result, channel)).status).toBe("blocked");
    expect(sends).toBe(1);
    env.conversation.handBack();
    const resumed = await runCustomerResponse(env.conversation.snapshot(), {
      clock: env.clock,
      catalog: createSyntheticCatalog(),
      model: env.model,
      checkCurrent: env.conversation.checkCurrent,
    });
    expect(resumed.status).toBe("ready");
  });

  test.each(["timeout", "malformed", "uncertain"])(
    "uncertain sends are never blindly retried: %s",
    async (kind) => {
      const env = await prepared();
      let sends = 0;
      const channel = {
        async send() {
          sends++;
          if (kind === "timeout") throw new Error("synthetic timeout");
          return kind === "malformed" ? { status: "unknown" } : { status: "uncertain" };
        },
      };
      expect((await env.conversation.dispatch(env.turn, env.result, channel)).status).toBe(
        "uncertain",
      );
      expect((await env.conversation.dispatch(env.turn, env.result, channel)).status).toBe(
        "blocked",
      );
      expect(() => env.conversation.handBack()).toThrow("reconciliation");
      expect(env.conversation.controlMode).toBe("human");
      expect(sends).toBe(1);
    },
  );

  test("records the already-in-flight boundary without undoing takeover", async () => {
    const env = await prepared();
    const result = await env.conversation.dispatch(env.turn, env.result, {
      async send() {
        env.conversation.takeOver();
        return { status: "accepted", providerMessageId: "in-flight" };
      },
    });
    expect(result.status).toBe("accepted");
    expect(env.conversation.controlMode).toBe("human");
  });

  test("serializes sends across revisions while preserving newer inbound messages", async () => {
    const env = await prepared();
    let complete: ((value: unknown) => void) | undefined;
    let sends = 0;
    const first = env.conversation.dispatch(env.turn, env.result, {
      send() {
        sends++;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    });
    env.conversation.receive("m2", "Different product");
    const newTurn = env.conversation.snapshot();
    const newRun = await runCustomerResponse(newTurn, {
      clock: env.clock,
      catalog: createSyntheticCatalog(),
      model: env.model,
      checkCurrent: env.conversation.checkCurrent,
    });
    const channel = {
      async send() {
        sends++;
        return { status: "accepted", providerMessageId: "second" };
      },
    };
    expect(await env.conversation.dispatch(newTurn, newRun, channel)).toEqual({
      status: "blocked",
      reason: "send_in_flight",
    });
    expect(sends).toBe(1);
    complete?.({ status: "accepted", providerMessageId: "first" });
    expect((await first).status).toBe("accepted");
    const next = env.conversation.snapshot();
    expect(next.currentMessageIds).toEqual(["m2"]);
    // The accepted first reply also changed history, invalidating the intervening run.
    expect((await env.conversation.dispatch(newTurn, newRun, channel)).status).toBe("blocked");
    const nextRun = await runCustomerResponse(next, {
      clock: env.clock,
      catalog: createSyntheticCatalog(),
      model: env.model,
      checkCurrent: env.conversation.checkCurrent,
    });
    expect((await env.conversation.dispatch(next, nextRun, channel)).status).toBe("accepted");
    expect(sends).toBe(2);
    env.conversation.receive("m3", "One more question");
    expect(env.conversation.snapshot().currentMessageIds).toEqual(["m3"]);
  });

  test("a hanging channel times out as uncertain, releases timers and observes a late rejection", async () => {
    const env = await prepared();
    let signal: AbortSignal | undefined;
    let rejectLate: ((error: Error) => void) | undefined;
    let sends = 0;
    const channel = {
      send(_action: { actionId: string; text: string }, options: { signal: AbortSignal }) {
        sends++;
        signal = options.signal;
        return new Promise((_, reject) => {
          rejectLate = reject;
        });
      },
    };
    const pending = env.conversation.dispatch(env.turn, env.result, channel);
    env.clock.advance(5000);
    expect((await pending).status).toBe("uncertain");
    expect(signal?.aborted).toBe(true);
    expect(env.clock.pendingTimers).toBe(0);
    rejectLate?.(new Error("late channel rejection"));
    await Promise.resolve();
    expect((await env.conversation.dispatch(env.turn, env.result, channel)).status).toBe("blocked");
    expect(sends).toBe(1);
  });

  test("definitive rejection is distinct and does not replay the same action", async () => {
    const env = await prepared();
    const channel = {
      async send() {
        return { status: "rejected" };
      },
    };
    expect((await env.conversation.dispatch(env.turn, env.result, channel)).status).toBe(
      "rejected",
    );
    expect(await env.conversation.dispatch(env.turn, env.result, channel)).toEqual({
      status: "blocked",
      reason: "duplicate",
    });
  });
});
