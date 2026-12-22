import { modelStepSchema } from "./contracts.ts";

// Private synthetic-evaluation evidence only. Never copy arbitrary provider
// objects, request headers, errors or opaque reasoning into review artifacts.
function selectFields(value: unknown, names: string[]) {
  const selected: Record<string, unknown> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return selected;
  for (const name of names) {
    const field: unknown = Reflect.get(value, name);
    if (typeof field === "string") selected[name] = field.slice(0, 1500);
    else if (typeof field === "number" && Number.isFinite(field)) selected[name] = field;
  }
  return selected;
}

export function captureModelReviewOutput(value: unknown) {
  const parsed = modelStepSchema.safeParse(value);
  if (parsed.success) return { status: "validated" as const, step: parsed.data };
  const fields = selectFields(value, ["kind", "name"]);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const argumentsValue: unknown = Reflect.get(value, "arguments");
    if (argumentsValue && typeof argumentsValue === "object") {
      fields.arguments = selectFields(argumentsValue, ["query", "productId"]);
    }
    const proposal: unknown = Reflect.get(value, "proposal");
    if (proposal && typeof proposal === "object" && !Array.isArray(proposal)) {
      const projected = selectFields(proposal, ["kind", "text", "missing", "reason"]);
      const claims: unknown = Reflect.get(proposal, "claims");
      if (Array.isArray(claims)) {
        projected.claims = claims
          .slice(0, 10)
          .map((claim: unknown) =>
            selectFields(claim, [
              "productId",
              "variantId",
              "currency",
              "priceMinor",
              "availableStock",
            ]),
          );
      }
      fields.proposal = projected;
    }
  }
  return { status: "rejected" as const, fields };
}

export type ModelReviewOutput = ReturnType<typeof captureModelReviewOutput>;
