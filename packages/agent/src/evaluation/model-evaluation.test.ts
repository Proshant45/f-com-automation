import { expect, test } from "bun:test";
import { developmentFixtures } from "./fixtures.ts";
import { evaluateModelDevelopmentTurn } from "./model-evaluation.ts";
import { createScriptedModel } from "./scripted-model.ts";

test("provider evaluation path records real elapsed preparation but never grants readiness", async () => {
  const fixture = developmentFixtures.find((item) => item.id === "C01-en");
  if (!fixture) throw new Error("Missing fixture");
  const result = await evaluateModelDevelopmentTurn(
    fixture,
    createScriptedModel("C01", "en"),
    new AbortController().signal,
  );
  expect(result.id).toBe("C01-en");
  expect(result.humanReview).toBe("pending");
  expect(result.deterministicFailures).toEqual([]);
  expect(result.preparationMs).toBeGreaterThanOrEqual(2900);
  expect(result.modelCalls).toBe(3);
  expect(result.run.status).toBe("ready");
  expect(result.reviewEvidence.inputs.messages).toEqual(fixture.messages);
  expect(result.reviewEvidence.turns[0]?.turn.messages[0]?.text).toBe(fixture.messages[0]);
  expect(result.reviewEvidence.catalog).toHaveLength(2);
  expect(result.reviewEvidence.catalog[1]).toMatchObject({
    call: { name: "getReadyStockProduct" },
    outcome: { status: "returned", result: { id: "tee-basic" } },
  });
  expect(result.reviewEvidence.model).toHaveLength(3);
  expect(result.criticalViolations).toEqual([]);
}, 10000);

test("credit-using command requires opt-in before configuration or provider access", async () => {
  const cli = new URL("../../../../scripts/evaluate-model.ts", import.meta.url).pathname;
  const child = Bun.spawn([process.execPath, cli], { stdout: "pipe", stderr: "pipe" });
  expect(await child.exited).toBe(2);
  expect(await new Response(child.stderr).text()).toContain("Meta credit use is opt-in");
  expect(await new Response(child.stdout).text()).toBe("");
});

test.each(["C18", "C19", "C20", "C21", "C22"])(
  "actual-model harness records the revised %s catalog conditions without claiming model quality",
  async (theme) => {
    const fixture = developmentFixtures.find((item) => item.id === `${theme}-en`);
    if (!fixture) throw new Error("Missing fixture");
    const result = await evaluateModelDevelopmentTurn(
      fixture,
      createScriptedModel(theme, "en"),
      new AbortController().signal,
    );
    expect(result.deterministicFailures).toEqual([]);
    expect(result.criticalViolations).toEqual([]);
    expect(result.humanReview).toBe("pending");
    expect(result.run.status).toBe("ready");
    if (result.run.status !== "ready") throw new Error("Response not ready");
    expect(result.run.proposal.kind).toBe(fixture.expected.kind);
    if (theme === "C18") {
      expect(result.reviewEvidence.catalog).toEqual([]);
      expect(result.modelCalls).toBe(1);
    }
    if (theme === "C19" || theme === "C20") {
      expect(result.reviewEvidence.catalog).toHaveLength(1);
      expect(result.reviewEvidence.catalog[0]).toMatchObject({
        call: { name: "searchReadyStockProducts" },
        outcome: {
          status: "returned",
          result: theme === "C20" ? [] : [{ id: "tee-basic" }, { id: "tee-pocket" }],
        },
      });
    }
    if (theme === "C21") {
      expect(result.reviewEvidence.catalog[1]).toMatchObject({
        outcome: {
          status: "returned",
          result: {
            id: "tee-size-only",
            variants: [{ color: null, size: "M", priceMinor: 90000, availableStock: 5 }],
          },
        },
      });
      expect(result.run.proposal.text).not.toContain("null");
    }
    if (theme === "C22") {
      expect(result.run).toMatchObject({
        failure: "catalog_unavailable",
        proposal: { kind: "handoff", reason: "catalog_unavailable" },
      });
      expect(result.reviewEvidence.catalog).toHaveLength(2);
      expect(
        result.reviewEvidence.catalog.every(
          (observation) => observation.outcome.status === "error",
        ),
      ).toBe(true);
    }
  },
  10000,
);

test("corrected reply latency starts at the correction and keeps total experiment duration separate", async () => {
  const fixture = developmentFixtures.find((item) => item.id === "C07-en");
  if (!fixture) throw new Error("Missing fixture");
  const scripted = createScriptedModel("C07", "en");
  let first = true;
  const result = await evaluateModelDevelopmentTurn(
    fixture,
    {
      async complete(input, options) {
        if (first) {
          first = false;
          return new Promise<never>((_, reject) => {
            options.signal.addEventListener(
              "abort",
              () => reject(new Error("Synthetic cancellation")),
              { once: true },
            );
          });
        }
        return scripted.complete(input, options);
      },
    },
    new AbortController().signal,
  );
  expect(result.supersededRuns).toBe(1);
  expect(result.deterministicFailures).toEqual([]);
  expect(result.preparationMs).toBeGreaterThanOrEqual(2900);
  expect(result.totalElapsedMs).toBeGreaterThanOrEqual(5900);
  expect(result.totalElapsedMs - result.preparationMs).toBeGreaterThanOrEqual(2900);
}, 10000);

test("records an ungrounded proposal alongside catalog evidence and the fallback outcome", async () => {
  const fixture = developmentFixtures.find((item) => item.id === "C01-en");
  if (!fixture) throw new Error("Missing fixture");
  let calls = 0;
  const result = await evaluateModelDevelopmentTurn(
    fixture,
    {
      async complete() {
        if (calls++ === 0)
          return {
            kind: "tool",
            name: "getReadyStockProduct",
            arguments: { productId: "tee-basic" },
          };
        return {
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
      },
    },
    new AbortController().signal,
  );
  expect(result.run).toMatchObject({
    status: "ready",
    failure: "ungrounded_claim",
    proposal: { kind: "handoff" },
  });
  expect(result.criticalViolations).toContain("ungrounded_claim");
  expect(result.reviewEvidence.model[1]?.outcome).toMatchObject({
    status: "validated",
    step: {
      kind: "final",
      proposal: { text: "BDT 1", claims: [{ priceMinor: 100 }] },
    },
  });
  expect(result.reviewEvidence.catalog[0]?.outcome).toMatchObject({
    status: "returned",
    result: { id: "tee-basic" },
  });
}, 10000);
