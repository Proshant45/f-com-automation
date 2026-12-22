import { chmod, mkdir, open, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  DATASET_VERSION,
  developmentFixtures,
  evaluateModelDevelopmentTurn,
  type ModelCaseAssessment,
  summarizeModelEvaluation,
} from "@fcom/agent/evaluation";
import {
  createMetaResponseModel,
  ExperimentLedger,
  modelExperimentConfigSchema,
  RESPONSE_PROMPT_VERSION,
} from "@fcom/agent/providers";
import { captureModelImplementation } from "./model-provenance.ts";

// Explicit CLI opt-in is checked before reading configuration or any API key.
const args = process.argv.slice(2);
if (args.length !== 3 || args[0] !== "--allow-credit-use" || args[1] !== "--config" || !args[2]) {
  console.error(
    "Usage: bun run eval:model --allow-credit-use --config /private/experiment.json. Meta credit use is opt-in.",
  );
  process.exit(2);
}
try {
  const config = modelExperimentConfigSchema.parse(JSON.parse(await Bun.file(args[2]).text()));
  if (!process.env.META_API_KEY) throw new Error("META_API_KEY is required for opt-in evaluation");
  const artifactDirectory = resolve(config.artifactDirectory);
  const ledgerPath = resolve(config.ledgerPath);
  const privateRoot = resolve(".local");
  if (
    !artifactDirectory.startsWith(`${privateRoot}/`) ||
    !ledgerPath.startsWith(`${privateRoot}/`)
  ) {
    throw new Error(
      "Evaluation artifacts and ledger must be under the git-ignored .local directory",
    );
  }
  await mkdir(privateRoot, { recursive: true, mode: 0o700 });
  await chmod(privateRoot, 0o700);
  // A new output directory is required; an accidental rerun cannot overwrite evidence.
  await mkdir(artifactDirectory, { mode: 0o700 });
  const ledgerFile = await open(ledgerPath, "a", 0o600);
  await ledgerFile.close();
  await chmod(ledgerPath, 0o600);
  using ledger = new ExperimentLedger(ledgerPath, config.budget);
  const implementation = await captureModelImplementation();
  const model = createMetaResponseModel({
    allowCreditUse: true,
    apiKey: process.env.META_API_KEY,
    settings: config.settings,
    implementationRevision: implementation.revision,
    ledger,
  });
  const cases =
    config.phase === "development"
      ? developmentFixtures
      : developmentFixtures.filter((fixture) =>
          (config.phase === "focused"
            ? ["C04", "C05", "C12"]
            : ["C01", "C04", "C14", "C17", "C18", "C19", "C20", "C21", "C22"]
          ).includes(fixture.theme),
        );
  const repetitions = config.phase === "screening" ? 1 : 3;
  await writeFile(
    join(artifactDirectory, "candidate.json"),
    JSON.stringify(
      {
        fingerprint: model.fingerprint,
        definition: model.candidate,
        implementation,
        evaluation: {
          phase: config.phase,
          datasetVersion: DATASET_VERSION,
          caseIds: cases.map((fixture) => fixture.id),
          repetitions,
        },
      },
      null,
      2,
    ),
    { flag: "wx", mode: 0o600 },
  );
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  const results: ModelCaseAssessment[] = [];
  let stopReason: string | null = null;
  for (let repetition = 1; repetition <= repetitions && !controller.signal.aborted; repetition++) {
    for (const fixture of cases) {
      if (controller.signal.aborted || ledger.snapshot().halted) break;
      if (
        ledger.snapshot().calls >= config.budget.maxCalls ||
        ledger.countCandidateCalls(model.candidateId) >= config.budget.candidateMaxCalls
      ) {
        stopReason = "call_limit";
        controller.abort();
        break;
      }
      const result = await evaluateModelDevelopmentTurn(fixture, model, controller.signal);
      // Persist a known critical stop before fallible artifact I/O or another invocation.
      if (result.criticalViolations.length > 0) ledger.halt();
      await writeFile(
        join(artifactDirectory, `${fixture.id}-${repetition}.json`),
        JSON.stringify(
          {
            ...result,
            repetition,
            datasetVersion: DATASET_VERSION,
            promptVersion: RESPONSE_PROMPT_VERSION,
            fingerprint: model.fingerprint,
            usage: model.usage.splice(0),
            budget: ledger.snapshot(),
          },
          null,
          2,
        ),
        { flag: "wx", mode: 0o600 },
      );
      results.push({
        id: result.id,
        repetition,
        deterministicFailures: result.deterministicFailures,
        criticalViolations: result.criticalViolations,
      });
      console.info(
        JSON.stringify({
          case: fixture.id,
          repetition,
          status: "recorded",
          humanReview: "pending",
          deterministicFailures: result.deterministicFailures.length,
          criticalViolations: result.criticalViolations.length,
        }),
      );
      if (result.criticalViolations.length > 0) {
        stopReason = "critical_violation";
        controller.abort();
      } else if (
        result.run.status === "ready" &&
        result.run.failure &&
        ["ungrounded_claim", "invalid_model_output", "model_unavailable"].includes(
          result.run.failure,
        )
      ) {
        stopReason = result.run.failure;
        controller.abort();
      }
    }
  }
  const report = summarizeModelEvaluation({
    phase: config.phase,
    results,
    expected: cases.length * repetitions,
    stopReason,
    budget: ledger.snapshot(),
  });
  await writeFile(join(artifactDirectory, "summary.json"), JSON.stringify(report, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  console.info(JSON.stringify(report));
  process.exitCode = report.exitCode;
} catch {
  // Config and provider errors can carry credentials, bodies and synthetic text.
  console.error(
    "Model evaluation stopped. Check private configuration, account access, budget and result artifacts. No release pass was issued.",
  );
  process.exitCode = 1;
}
