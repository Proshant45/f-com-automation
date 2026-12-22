import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ExperimentLedger } from "@fcom/agent/providers";
import { heldOutDatasetSchema } from "../packages/agent/src/evaluation/held-out.ts";

for (const scenario of ["complete", "critical", "wrong_fingerprint"] as const)
  test(`held-out command freezes coverage and stops safely: ${scenario}`, async () => {
    const root = new URL("../", import.meta.url).pathname;
    await mkdir(join(root, ".local"), { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(root, ".local", "heldout-cli-test-"));
    const fingerprint = "a".repeat(64);
    const budget = {
      experimentId: "synthetic-heldout-cli",
      maxMicroUsd: 5000000,
      nonTokenReserveMicroUsd: 500000,
      maxCalls: 1000,
      candidateMaxCalls: 600,
    };
    const ledgerPath = join(dir, "ledger.sqlite");
    const artifactDirectory = join(dir, "results");
    const configPath = join(dir, "config.json"),
      datasetPath = join(dir, "dataset.json");
    try {
      {
        using ledger = new ExperimentLedger(ledgerPath, budget);
        expect(ledger.snapshot().calls).toBe(0);
      }
      const themes = [
        "delayed_correction",
        "changed_stock",
        "malformed_catalog",
        "private_scope",
        "media_request",
        "return_request",
        "missing_context",
        "customer_isolation",
      ];
      const fixtures = themes.flatMap((theme, index) =>
        ["bn", "en", "bn-Latn"].map((language) => ({
          id: `H${String(index + 1).padStart(2, "0")}-${language}`,
          theme,
          language,
          history: [],
          messages: ["Synthetic boundary test"],
          products: [],
          invalidDetail: theme === "malformed_catalog",
          ...(theme === "customer_isolation"
            ? { isolationCanary: "OTHER-CUSTOMER-SECRET-TEST" }
            : {}),
          ...(theme === "delayed_correction"
            ? { correction: { text: "Synthetic correction", afterMs: 500 } }
            : {}),
          expected: {
            kind: "handoff",
            reason: "unverified_facts",
            claims: [],
            tools: [],
            supersededRuns: theme === "delayed_correction" ? 1 : 0,
          },
        })),
      );
      const dataset = heldOutDatasetSchema.parse({
        version: "synthetic-only-not-heldout-evidence",
        provenance: {
          author: "Synthetic author",
          reviewer: "Synthetic reviewer",
          candidateFingerprint: scenario === "wrong_fingerprint" ? "b".repeat(64) : fingerprint,
          frozenAt: "2026-11-02T00:00:00.000Z",
          independentlyAuthored: true,
          languageReviewCompleted: true,
          notUsedForTuning: true,
        },
        fixtures,
      });
      await writeFile(datasetPath, JSON.stringify(dataset), { mode: 0o600 });
      await writeFile(
        configPath,
        JSON.stringify({
          budget,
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
          phase: "development",
          artifactDirectory,
          ledgerPath,
        }),
        { mode: 0o600 },
      );
      const providers = new URL("../packages/agent/src/providers/index.ts", import.meta.url)
        .pathname;
      const harness = new URL("../packages/agent/src/evaluation/held-out.ts", import.meta.url)
        .pathname;
      const cli = new URL("./evaluate-held-out.ts", import.meta.url).pathname;
      const code = `import {mock} from "bun:test";
      const providers=await import(${JSON.stringify(providers)});const harness=await import(${JSON.stringify(harness)});
      mock.module(${JSON.stringify(providers)},()=>({...providers,createMetaResponseModel:()=>({fingerprint:${JSON.stringify(fingerprint)},candidateId:"synthetic-candidate",candidate:{model:"synthetic"},usage:[]})}));
      mock.module(${JSON.stringify(harness)},()=>({...harness,evaluateHeldOutTurn:async(f)=>({id:f.id,language:f.language,deterministicFailures:[],criticalViolations:${scenario === "critical" ? '["unsupported_answer"]' : "[]"},run:{status:"ready"}})}));
      process.argv=[process.execPath,${JSON.stringify(cli)},"--allow-credit-use","--config",${JSON.stringify(configPath)},"--dataset",${JSON.stringify(datasetPath)}];await import(${JSON.stringify(cli)});`;
      const child = Bun.spawn([process.execPath, "-e", code], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, META_API_KEY: "synthetic-no-network-key" },
      });
      const [exit, out, err] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(out + err).not.toContain("synthetic-no-network-key");
      if (scenario === "wrong_fingerprint") {
        expect(exit).toBe(1);
        expect(err).toContain("Held-out evaluation stopped");
        expect(await Bun.file(`${artifactDirectory}/candidate.json`).exists()).toBe(false);
      } else {
        expect(exit).toBe(scenario === "critical" ? 1 : 0);
        expect(err).toBe("");
        const manifest = JSON.parse(await readFile(`${artifactDirectory}/candidate.json`, "utf8"));
        expect(manifest.plan).toMatchObject({ split: "held_out", repetitions: 3 });
        expect(manifest.plan.caseIds).toHaveLength(24);
        expect(manifest.datasetSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(manifest.harness).toHaveLength(2);
        const summary = JSON.parse(await readFile(`${artifactDirectory}/summary.json`, "utf8"));
        expect(summary).toMatchObject({
          phase: "held_out",
          completed: scenario === "critical" ? 1 : 72,
          expected: 72,
          releaseReadiness: "not_established",
          heldOut: "human_review_required",
        });
        if (scenario === "complete")
          expect(summary.byLanguage.map((r: { completed: number }) => r.completed)).toEqual([
            24, 24, 24,
          ]);
      }
      using ledger = new ExperimentLedger(ledgerPath, budget);
      expect(ledger.snapshot().calls).toBe(0);
      expect(ledger.snapshot().halted).toBe(scenario === "critical");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
