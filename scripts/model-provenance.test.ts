import { expect, test } from "bun:test";
import { captureModelImplementation } from "./model-provenance.ts";

test("model provenance captures adapter, orchestration, fixtures, dependencies and runtime", async () => {
  const snapshot = await captureModelImplementation();
  expect(snapshot.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(snapshot.runtime).toEqual({ name: "Bun", version: Bun.version });
  for (const path of [
    "bun.lock",
    "packages/agent/src/providers/meta.ts",
    "packages/agent/src/providers/prompt.ts",
    "packages/agent/src/response/runner.ts",
    "packages/agent/src/evaluation/fixtures.ts",
    "scripts/evaluate-model.ts",
  ]) {
    expect(snapshot.files.find((file) => file.path === path)?.sha256).toMatch(/^[a-f0-9]{64}$/);
  }
  expect(await captureModelImplementation()).toEqual(snapshot);
});
