import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("ordinary worker composition does not release automation or admit runtime credit", () => {
  const worker = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const release = readFileSync(
    new URL("../../../packages/inbox/src/release.ts", import.meta.url),
    "utf8",
  );
  expect(release).toContain("export const AUTOMATION_RELEASE_READY = false");
  expect(worker).not.toContain("automation:");
  expect(worker).not.toContain("released: true");
  expect(worker).not.toContain("@fcom/inbox/runtime-credit");
});
