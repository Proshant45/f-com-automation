import { expect, test } from "bun:test";
import { ModelProviderError } from "../providers/meta.ts";
import { captureModelReviewOutput } from "../response/review-output.ts";
import {
  type CatalogObservation,
  type ModelObservation,
  recordCatalogEvidence,
  recordModelEvidence,
} from "./review-evidence.ts";
import { createSyntheticCatalog } from "./synthetic.ts";

const input = {
  language: "en" as const,
  messages: [
    { id: "m", revision: 1, role: "customer" as const, sentAt: 1000, text: "Black M price?" },
  ],
  contextTruncated: false,
  exchanges: [],
};

test("retains a rejected proposal's bounded domain fields and strips unrelated provider data", () => {
  const evidence = captureModelReviewOutput({
    kind: "final",
    apiKey: "synthetic-key",
    headers: { Authorization: "synthetic-bearer" },
    encrypted_content: "opaque-reasoning",
    proposal: {
      kind: "answer",
      text: "Unverified price",
      token: "synthetic-token",
      claims: [
        {
          productId: "tee",
          variantId: "v",
          priceMinor: "free",
          availableStock: 3,
          currency: "BDT",
          password: "synthetic-password",
        },
      ],
    },
  });
  expect(evidence.status).toBe("rejected");
  expect(evidence).toMatchObject({
    fields: {
      proposal: { text: "Unverified price", claims: [{ priceMinor: "free", availableStock: 3 }] },
    },
  });
  for (const omitted of [
    "synthetic-key",
    "synthetic-bearer",
    "opaque-reasoning",
    "synthetic-token",
    "synthetic-password",
  ]) {
    expect(JSON.stringify(evidence)).not.toContain(omitted);
  }
});

test("captures structured model facts before runner fallback can replace them", async () => {
  const observations: ModelObservation[] = [];
  const output = {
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
  const model = recordModelEvidence(
    {
      async complete() {
        return output;
      },
    },
    observations,
    "initial",
  );
  expect(await model.complete(input, { signal: new AbortController().signal })).toEqual(output);
  expect(observations[0]).toMatchObject({
    phase: "initial",
    input: { messages: [{ text: "Black M price?" }] },
    outcome: { status: "validated", step: output },
  });
});

test("records provider rejection codes and projected proposals without raw errors or bodies", async () => {
  const observations: ModelObservation[] = [];
  const projected = captureModelReviewOutput({
    kind: "tool",
    name: "createOrder",
    arguments: { apiKey: "synthetic-private" },
  });
  const model = recordModelEvidence(
    {
      async complete() {
        throw new ModelProviderError("invalid_response", projected);
      },
    },
    observations,
    "initial",
  );
  await expect(model.complete(input, { signal: new AbortController().signal })).rejects.toThrow();
  expect(observations[0]?.outcome).toMatchObject({
    status: "error",
    category: "provider",
    reason: "invalid_response",
    reviewOutput: { status: "rejected", fields: { name: "createOrder" } },
  });
  expect(JSON.stringify(observations)).not.toContain("synthetic-private");
  const unknown = recordModelEvidence(
    {
      async complete() {
        throw new Error("private bearer synthetic-secret");
      },
    },
    observations,
    "corrected",
  );
  await expect(unknown.complete(input, { signal: new AbortController().signal })).rejects.toThrow();
  expect(observations[1]?.outcome).toEqual({
    status: "error",
    category: "unknown",
    reason: "model_exception",
  });
  expect(JSON.stringify(observations)).not.toContain("synthetic-secret");
});

test("catalog evidence includes actual read arguments and normalized results", async () => {
  const observations: CatalogObservation[] = [];
  const catalog = recordCatalogEvidence(createSyntheticCatalog(), observations);
  await catalog.getProduct("tee-basic", { signal: new AbortController().signal });
  expect(observations[0]).toMatchObject({
    call: { name: "getReadyStockProduct", arguments: { productId: "tee-basic" } },
    outcome: { status: "returned", result: { id: "tee-basic" } },
  });
  const outcome = observations[0]?.outcome;
  if (outcome?.status !== "returned" || Array.isArray(outcome.result))
    throw new Error("Missing product evidence");
  expect(outcome.result.variants).toHaveLength(3);
  expect(outcome.result.variants[0]?.priceMinor).toBe(50000);
});
