import { expect, test } from "bun:test";
import { errorDiagnostics } from "./error-diagnostics.ts";

test("unknown and cyclic errors produce bounded secret-free diagnostics", () => {
  const cycle = new Error("synthetic-sensitive-error");
  cycle.cause = cycle;
  for (const error of [cycle, null, "synthetic-sensitive-error", { code: "ECONNREFUSED" }]) {
    expect(errorDiagnostics(error)).toEqual({ failureCategory: "unexpected_error" });
  }
});
