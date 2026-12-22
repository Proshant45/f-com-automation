import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// Freeze the implementation used by the operator-run evaluation, not a Git HEAD
// that may omit uncommitted source. No environment, customer data or artifacts.
export async function captureModelImplementation() {
  const paths = [
    "package.json",
    "bun.lock",
    "packages/agent/package.json",
    "packages/agent/src/providers/index.ts",
    "packages/agent/src/providers/meta.ts",
    "packages/agent/src/providers/prompt.ts",
    "packages/agent/src/providers/budget.ts",
    "packages/agent/src/providers/experiment-config.ts",
    "packages/agent/src/response/contracts.ts",
    "packages/agent/src/response/index.ts",
    "packages/agent/src/response/runner.ts",
    "packages/agent/src/response/review-output.ts",
    "packages/agent/src/evaluation/model-evaluation.ts",
    "packages/agent/src/evaluation/index.ts",
    "packages/agent/src/evaluation/model-report.ts",
    "packages/agent/src/evaluation/review-evidence.ts",
    "packages/agent/src/evaluation/fixtures.ts",
    "packages/agent/src/evaluation/offline.ts",
    "packages/agent/src/evaluation/synthetic.ts",
    "scripts/evaluate-model.ts",
    "scripts/raise-model-call-allowance.ts",
    "scripts/model-provenance.ts",
  ];
  const files = await Promise.all(
    paths.map(async (path) => ({
      path,
      sha256: createHash("sha256")
        .update(await readFile(new URL(`../${path}`, import.meta.url)))
        .digest("hex"),
    })),
  );
  const runtime = { name: "Bun", version: Bun.version };
  return {
    revision: createHash("sha256").update(JSON.stringify({ runtime, files })).digest("hex"),
    runtime,
    files,
  };
}
