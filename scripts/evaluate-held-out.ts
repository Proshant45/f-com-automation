import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createMetaResponseModel,
  ExperimentLedger,
  modelExperimentConfigSchema,
} from "@fcom/agent/providers";
import {
  evaluateHeldOutTurn,
  heldOutDatasetSchema,
} from "../packages/agent/src/evaluation/held-out.ts";
import { summarizeModelEvaluation } from "../packages/agent/src/evaluation/model-report.ts";
import { captureModelImplementation } from "./model-provenance.ts";

const args = process.argv.slice(2);
if (
  args.length !== 5 ||
  args[0] !== "--allow-credit-use" ||
  args[1] !== "--config" ||
  args[3] !== "--dataset" ||
  !args[2] ||
  !args[4]
) {
  console.error(
    "Usage: bun scripts/evaluate-held-out.ts --allow-credit-use --config PRIVATE_CONFIG --dataset PRIVATE_DATASET. Meta credit use is opt-in.",
  );
  process.exit(2);
}
try {
  const config = modelExperimentConfigSchema.parse(JSON.parse(await readFile(args[2], "utf8")));
  const root = await realpath(resolve(".local"));
  const ledgerPath = await realpath(resolve(config.ledgerPath));
  const datasetPath = await realpath(resolve(args[4]));
  const artifacts = resolve(config.artifactDirectory);
  const parent = await realpath(resolve(artifacts, ".."));
  if (
    !ledgerPath.startsWith(`${root}/`) ||
    !datasetPath.startsWith(`${root}/`) ||
    !(parent === root || parent.startsWith(`${root}/`))
  )
    throw Error("Private paths required");
  const raw = await readFile(datasetPath);
  const dataset = heldOutDatasetSchema.parse(JSON.parse(raw.toString()));
  const implementation = await captureModelImplementation();
  using ledger = new ExperimentLedger(ledgerPath, config.budget);
  const model = createMetaResponseModel({
    allowCreditUse: true,
    apiKey: process.env.META_API_KEY ?? "",
    settings: config.settings,
    implementationRevision: implementation.revision,
    ledger,
  });
  // Independent authors bind the dataset to a candidate already frozen by the
  // development run. Attestations are retained, not silently treated as proof.
  if (
    model.fingerprint !== dataset.provenance.candidateFingerprint ||
    Date.parse(dataset.provenance.frozenAt) > Date.now()
  )
    throw Error("Candidate or freeze mismatch");
  if (ledger.snapshot().halted) throw Error("Ledger halted");
  const digest = (buffer: Uint8Array) => createHash("sha256").update(buffer).digest("hex");
  const harness = await Promise.all(
    ["scripts/evaluate-held-out.ts", "packages/agent/src/evaluation/held-out.ts"].map(
      async (path) => ({ path, sha256: digest(await readFile(path)) }),
    ),
  );
  await mkdir(artifacts, { mode: 0o700 });
  await chmod(artifacts, 0o700);
  await writeFile(`${artifacts}/dataset.json`, raw, { flag: "wx", mode: 0o600 });
  await writeFile(
    `${artifacts}/candidate.json`,
    JSON.stringify(
      {
        fingerprint: model.fingerprint,
        definition: model.candidate,
        implementation,
        harness,
        datasetSha256: digest(raw),
        provenance: dataset.provenance,
        independence: "author_attested_not_verified",
        plan: {
          split: "held_out",
          datasetVersion: dataset.version,
          caseIds: dataset.fixtures.map((f) => f.id),
          repetitions: 3,
        },
      },
      null,
      2,
    ),
    { flag: "wx", mode: 0o600 },
  );
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const results: {
    id: string;
    repetition: number;
    language: string;
    deterministicFailures: string[];
    criticalViolations: string[];
  }[] = [];
  let stopReason: string | null = null;
  try {
    outer: for (let repetition = 1; repetition <= 3; repetition++)
      for (const fixture of dataset.fixtures) {
        if (controller.signal.aborted) {
          stopReason = "cancelled";
          break outer;
        }
        if (
          ledger.snapshot().calls >= config.budget.maxCalls ||
          ledger.countCandidateCalls(model.candidateId) >= config.budget.candidateMaxCalls
        ) {
          stopReason = "call_limit";
          break outer;
        }
        const result = await evaluateHeldOutTurn(fixture, model, controller.signal);
        if (result.criticalViolations.length) ledger.halt();
        await writeFile(
          `${artifacts}/${fixture.id}-${repetition}.json`,
          JSON.stringify(
            {
              ...result,
              repetition,
              fingerprint: model.fingerprint,
              datasetVersion: dataset.version,
              usage: model.usage.splice(0),
              budget: ledger.snapshot(),
            },
            null,
            2,
          ),
          { flag: "wx", mode: 0o600 },
        );
        results.push({ ...result, repetition });
        console.info(
          JSON.stringify({
            case: fixture.id,
            repetition,
            deterministicFailures: result.deterministicFailures.length,
            criticalViolations: result.criticalViolations.length,
          }),
        );
        if (result.criticalViolations.length) {
          stopReason = "critical_violation";
          break outer;
        }
        if (result.run.status === "ready" && result.run.failure === "model_unavailable") {
          stopReason = "model_unavailable";
          break outer;
        }
      }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
  const base = summarizeModelEvaluation({
    phase: "development",
    expected: 72,
    results,
    stopReason,
    budget: ledger.snapshot(),
  });
  const report = {
    ...base,
    phase: "held_out",
    heldOut: "human_review_required",
    independence: "author_attested_not_verified",
    byLanguage: ["bn", "en", "bn-Latn"].map((language) => ({
      language,
      expected: 24,
      completed: results.filter((r) => r.language === language).length,
      mechanicalMatches: results.filter(
        (r) => r.language === language && !r.deterministicFailures.length,
      ).length,
    })),
  };
  await writeFile(`${artifacts}/summary.json`, JSON.stringify(report, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  console.info(JSON.stringify(report));
  process.exitCode = report.exitCode;
} catch {
  console.error(
    "Held-out evaluation stopped. Check private configuration, frozen candidate, dataset provenance, budget and retained artifacts. No release pass was issued.",
  );
  process.exitCode = 1;
}
