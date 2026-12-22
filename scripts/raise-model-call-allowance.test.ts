import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { ExperimentLedger } from "@fcom/agent/providers";

test("operator command amends an existing private ledger once and rejects stale or broader requests", async () => {
  const root = new URL("../", import.meta.url).pathname;
  const privateRoot = join(root, ".local");
  await mkdir(privateRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(privateRoot, "allowance-test-"));
  const path = join(directory, "ledger.sqlite");
  const budget = {
    experimentId: "synthetic-cli",
    maxMicroUsd: 5000000,
    nonTokenReserveMicroUsd: 500000,
    maxCalls: 600,
    candidateMaxCalls: 600,
  };
  try {
    {
      using ledger = new ExperimentLedger(path, budget);
      ledger.reserve("prior", "fp", 100);
    }
    const request = {
      ledgerPath: path,
      experimentId: budget.experimentId,
      expectedMaxCalls: 600,
      maxCalls: 1000,
      reason: "Synthetic operator authorization",
    };
    async function run(input: unknown) {
      const child = Bun.spawn(
        [process.execPath, join(root, "scripts/raise-model-call-allowance.ts")],
        { cwd: root, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" },
      );
      const [code, out, err] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { code, out, err };
    }
    expect((await run({ ...request, experimentId: "wrong" })).code).toBe(1);
    expect((await run({ ...request, maxMicroUsd: 6000000 })).code).toBe(1);
    const success = await run(request);
    expect(success.code).toBe(0);
    expect(JSON.parse(success.out)).toMatchObject({
      previousMaxCalls: 600,
      maxCalls: 1000,
      budget: { calls: 1, chargedMicroUsd: 100, unsettledCalls: 1 },
    });
    const replay = await run(request);
    expect(replay.code).toBe(1);
    expect(JSON.parse(replay.err).reason).toBe("config_changed");
    using db = new Database(path, { readonly: true });
    expect(db.query("SELECT count(*) AS count FROM call_allowance_changes").get()).toEqual({
      count: 1,
    });
    expect((await run({ ...request, ledgerPath: join(directory, "missing.sqlite") })).code).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
