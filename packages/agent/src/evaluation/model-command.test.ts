import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ExperimentLedger } from "../providers/budget.ts";
import { modelExperimentConfigSchema } from "../providers/experiment-config.ts";

test.each([
  "ordinary_failure",
  "focused",
  "critical",
  "critical_artifact_failure",
  "revised_candidate_limit",
  "experiment_call_limit",
] as const)(
  "command exposes failing checks and durably stops critical screening: %s",
  async (scenario) => {
    const critical = scenario === "critical" || scenario === "critical_artifact_failure";
    const experimentLimit = scenario === "experiment_call_limit";
    const limited = scenario === "revised_candidate_limit" || experimentLimit;
    const artifactFailure = scenario === "critical_artifact_failure";
    const expected = 27;
    const root = new URL("../../../../", import.meta.url).pathname;
    const privateRoot = join(root, ".local");
    await mkdir(privateRoot, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(join(privateRoot, "model-command-test-"));
    try {
      const artifactDirectory = join(directory, "results");
      const configPath = join(directory, "experiment.json");
      await writeFile(
        configPath,
        JSON.stringify({
          budget: {
            experimentId: "synthetic-cli",
            maxMicroUsd: 5000000,
            nonTokenReserveMicroUsd: 1000,
            maxCalls: experimentLimit ? 4 : 600,
            candidateMaxCalls: limited ? 2 : 600,
          },
          settings: {
            model: "muse-spark-1.3",
            maxInputTokens: 6000,
            maxOutputTokens: 1000,
            inputMicroUsdPerMillion: 1250000,
            outputMicroUsdPerMillion: 4250000,
            pricingVerifiedAt: new Date().toISOString(),
          },
          creditOnlyConfirmed: true,
          availableCreditMicroUsd: 5000000,
          phase: scenario === "focused" ? "focused" : "screening",
          artifactDirectory,
          ledgerPath: join(directory, "ledger.sqlite"),
        }),
        { mode: 0o600 },
      );
      const privateConfig = modelExperimentConfigSchema.parse(
        JSON.parse(await readFile(configPath, "utf8")),
      );
      if (limited) {
        using prior = new ExperimentLedger(privateConfig.ledgerPath, privateConfig.budget);
        for (let index = 0; index < 3; index++) {
          const attempt = prior.reserve(`prior-${Math.floor(index / 2)}`, "prior-fingerprint", 100);
          prior.settle(attempt, 10);
        }
      }
      const providers = new URL("../providers/index.ts", import.meta.url).pathname;
      const evaluation = new URL("./index.ts", import.meta.url).pathname;
      const cli = new URL("../../../../scripts/evaluate-model.ts", import.meta.url).pathname;
      // Subprocess-only module replacements exercise the real command and artifact
      // handling without transport, credits, real credentials or three-second sleeps.
      const code = `
      import { mock } from "bun:test";
      const providers = await import(${JSON.stringify(providers)});
      const evaluation = await import(${JSON.stringify(evaluation)});
      mock.module(${JSON.stringify(providers)}, () => ({ ...providers,
        createMetaResponseModel: (options) => ({ fingerprint: "synthetic-fingerprint", candidateId: "synthetic-candidate", usage: [],
          complete() { ${limited ? 'const id = options.ledger.reserve("synthetic-candidate", "synthetic-fingerprint", 100); options.ledger.settle(id, 10);' : 'throw new Error("No network in command tests");'} } }) }));
      mock.module(${JSON.stringify(evaluation)}, () => ({ ...evaluation,
        evaluateModelDevelopmentTurn: async (fixture, model) => {
          ${limited ? "await model.complete();" : ""}
          ${artifactFailure ? `await Bun.write(${JSON.stringify(artifactDirectory)} + "/" + fixture.id + "-1.json", "synthetic collision");` : ""}
          return { id: fixture.id,
          deterministicFailures: ${limited ? "[]" : '["wrong_clarification"]'},
          criticalViolations: ${critical ? '["unsupported_answer"]' : "[]"},
          run: { status: "ready" }, humanReview: "pending" }; } }));
      process.argv = [process.execPath, ${JSON.stringify(cli)}, "--allow-credit-use", "--config", ${JSON.stringify(configPath)}];
      await import(${JSON.stringify(cli)});
    `;
      const child = Bun.spawn([process.execPath, "-e", code], {
        cwd: root,
        env: { ...process.env, META_API_KEY: "synthetic-cli-key" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(exitCode).toBe(1);
      expect(
        JSON.parse(await readFile(join(artifactDirectory, "candidate.json"), "utf8")),
      ).toMatchObject({
        fingerprint: "synthetic-fingerprint",
        implementation: {
          revision: expect.stringMatching(/^[a-f0-9]{64}$/),
          runtime: { name: "Bun", version: Bun.version },
        },
      });
      expect(stdout).not.toContain("synthetic-cli-key");
      if (artifactFailure) {
        expect(stderr).toContain("Model evaluation stopped");
        expect(stdout).toBe("");
      } else {
        expect(stderr).toBe("");
        expect(stdout).toContain(`"deterministicFailures":${limited ? 0 : 1}`);
        const report: unknown = JSON.parse(
          await readFile(join(artifactDirectory, "summary.json"), "utf8"),
        );
        expect(report).toMatchObject({
          completed: limited ? (experimentLimit ? 1 : 2) : critical ? 1 : expected,
          expected,
          deterministic: {
            status: limited ? "incomplete" : "failed",
            failedCases: limited ? 0 : critical ? 1 : expected,
          },
          stopReason: limited ? "call_limit" : critical ? "critical_violation" : null,
          modelQuality: "human_review_required",
          releaseReadiness: "not_established",
          exitCode: 1,
        });
        if (scenario === "focused") {
          const manifest = JSON.parse(
            await readFile(join(artifactDirectory, "candidate.json"), "utf8"),
          );
          expect(manifest.evaluation).toMatchObject({ phase: "focused", repetitions: 3 });
          expect(manifest.evaluation.caseIds).toEqual(evaluationCaseIds());
        } else if (!limited && !critical) {
          const manifest = JSON.parse(
            await readFile(join(artifactDirectory, "candidate.json"), "utf8"),
          );
          expect(manifest.evaluation).toMatchObject({
            phase: "screening",
            datasetVersion: "tshirt-development-v4",
            repetitions: 1,
          });
          expect(manifest.evaluation.caseIds).toEqual(
            ["C01", "C04", "C14", "C17", "C18", "C19", "C20", "C21", "C22"].flatMap((theme) =>
              ["bn", "en", "bn-Latn"].map((language) => `${theme}-${language}`),
            ),
          );
        }
      }
      {
        using reopened = new ExperimentLedger(privateConfig.ledgerPath, privateConfig.budget);
        expect(reopened.snapshot().halted).toBe(critical);
      }
      if (critical) {
        const nextArtifacts = join(directory, "retry-results");
        await writeFile(
          configPath,
          JSON.stringify({ ...privateConfig, artifactDirectory: nextArtifacts }),
        );
        const retry = Bun.spawn([process.execPath, "-e", code], {
          cwd: root,
          env: { ...process.env, META_API_KEY: "synthetic-cli-key" },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [retryExit, retryOutput, retryError] = await Promise.all([
          retry.exited,
          new Response(retry.stdout).text(),
          new Response(retry.stderr).text(),
        ]);
        expect(retryExit).toBe(1);
        expect(retryError).toBe("");
        expect(retryOutput).not.toContain('"case":');
        expect(
          JSON.parse(await readFile(join(nextArtifacts, "summary.json"), "utf8")),
        ).toMatchObject({
          completed: 0,
          deterministic: { status: "incomplete" },
          budget: { halted: true },
        });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

function evaluationCaseIds() {
  return ["C04", "C05", "C12"].flatMap((theme) =>
    ["bn", "en", "bn-Latn"].map((language) => `${theme}-${language}`),
  );
}
