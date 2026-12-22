import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExperimentLedger } from "@fcom/agent/providers";
import { openExistingMessengerTestLedger } from "./messenger-test-ledger.ts";

const budget = {
  experimentId: "synthetic-existing-test",
  maxMicroUsd: 5000000,
  nonTokenReserveMicroUsd: 500000,
  maxCalls: 1000,
  candidateMaxCalls: 600,
};

test("controlled test rejects an empty or absent ledger without initializing accounting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fcom-existing-ledger-"));
  try {
    const empty = join(directory, "empty.sqlite");
    const missing = join(directory, "missing.sqlite");
    await writeFile(empty, "", { mode: 0o600 });
    expect(() => openExistingMessengerTestLedger(empty, budget)).toThrow();
    expect(await readFile(empty, "utf8")).toBe("");
    expect(() => openExistingMessengerTestLedger(missing, budget)).toThrow();
    await expect(stat(missing)).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("controlled test preserves existing reservations and rejects a different experiment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fcom-existing-ledger-"));
  try {
    const path = join(directory, "existing.sqlite");
    {
      using original = new ExperimentLedger(path, budget);
      const settled = original.reserve("synthetic-candidate", "synthetic-fingerprint", 2000);
      original.settle(settled, 1000);
      original.reserve("synthetic-candidate", "synthetic-fingerprint", 2000);
    }
    expect(() =>
      openExistingMessengerTestLedger(path, { ...budget, experimentId: "another-experiment" }),
    ).toThrow("config_changed");
    using existing = openExistingMessengerTestLedger(path, budget);
    expect(existing.snapshot()).toEqual({
      calls: 2,
      chargedMicroUsd: 3000,
      unsettledCalls: 1,
      halted: false,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
