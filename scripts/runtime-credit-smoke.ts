import assert from "node:assert/strict";
import { readEnvironment } from "@fcom/config";
import { createDatabase } from "@fcom/db";
import { merchants } from "@fcom/db/schema";
import { applyRuntimeCreditCommand, createRuntimeCredit } from "@fcom/inbox/runtime-credit";

// Isolated migrated PostgreSQL only. Merchants, allowances and reservations are synthetic.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Runtime credit smoke database connection failed"));
const credit = createRuntimeCredit(database.db);
const runId = crypto.randomUUID();
const ids: string[] = [];

function expectStatus<T extends { status: string }>(result: T, status: T["status"]) {
  assert.equal(result.status, status, JSON.stringify(result));
  return result;
}

async function createMerchant(name: string) {
  const [row] = await database.db
    .insert(merchants)
    .values({ name: `${name} ${runId}` })
    .returning({ id: merchants.id });
  if (!row) throw new Error("Synthetic merchant was not saved");
  ids.push(row.id);
  return row.id;
}

function install(
  merchantId: string,
  ceilingMicroUsd: number,
  nonTokenReserveMicroUsd: number,
  maxCalls: number,
) {
  return applyRuntimeCreditCommand(database.db, {
    operation: "install",
    merchantId,
    ceilingMicroUsd,
    nonTokenReserveMicroUsd,
    maxCalls,
    reason: "Synthetic runtime credit smoke",
  });
}

async function snapshot(merchantId: string) {
  const shot = await credit.snapshot(merchantId);
  assert.equal(shot.status, "ok", JSON.stringify(shot));
  if (shot.status !== "ok") throw new Error("Runtime credit snapshot missing");
  return shot;
}

async function reserved(merchantId: string, key: string, amount: number) {
  const result = await credit.reserve(merchantId, key, amount);
  assert.equal(result.status, "reserved", JSON.stringify(result));
  if (result.status !== "reserved") throw new Error("Runtime credit reservation missing");
  return result;
}

async function eventKinds(merchantId: string) {
  const result = await database.pool.query<{ kind: string }>(
    "select kind from merchant_runtime_budget_events where merchant_id = $1",
    [merchantId],
  );
  return result.rows.map((row) => row.kind).sort();
}

async function runCommand(input: unknown) {
  const child = Bun.spawn(
    [process.execPath, new URL("./runtime-budget.ts", import.meta.url).pathname],
    {
      cwd: new URL("../", import.meta.url).pathname,
      env: process.env,
      stdin: new Blob([JSON.stringify(input)]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}

try {
  const missingMerchant = crypto.randomUUID();
  expectStatus(await install(missingMerchant, 1000, 100, 3), "merchant_unavailable");
  expectStatus(await credit.snapshot(missingMerchant), "not_configured");
  expectStatus(await credit.reserve(missingMerchant, "missing", 1), "not_configured");
  expectStatus(await credit.settle(missingMerchant, crypto.randomUUID(), 0), "not_configured");

  const primary = await createMerchant("credit-primary");
  expectStatus(await credit.reserve(primary, "early", 1), "not_configured");
  expectStatus(await install(primary, 1000, 100, 3), "installed");
  expectStatus(await install(primary, 1000, 100, 3), "unchanged");
  assert.deepEqual(await eventKinds(primary), ["installed"]);
  assert.deepEqual(await snapshot(primary), {
    status: "ok",
    ceilingMicroUsd: 1000,
    nonTokenReserveMicroUsd: 100,
    maxCalls: 3,
    halted: false,
    calls: 0,
    chargedMicroUsd: 0,
    unsettledCalls: 0,
    availableMicroUsd: 900,
  });

  const first = await reserved(primary, "a1", 200);
  assert.equal(first.replay, false);
  const replay = await reserved(primary, "a1", 200);
  assert.equal(replay.replay, true);
  assert.equal(replay.reservationId, first.reservationId);
  expectStatus(await credit.reserve(primary, "a1", 201), "conflict");
  await reserved(primary, "a2", 200);
  await reserved(primary, "a3", 200);
  // Charged use is 600 and the buffer is 100, so money remains. The call cap refuses.
  expectStatus(await credit.reserve(primary, "a4", 1), "exhausted");
  expectStatus(
    await applyRuntimeCreditCommand(database.db, {
      operation: "raise-call-allowance",
      merchantId: primary,
      expectedMaxCalls: 1,
      maxCalls: 4,
      reason: "Stale synthetic allowance",
    }),
    "conflict",
  );
  expectStatus(
    await applyRuntimeCreditCommand(database.db, {
      operation: "raise-call-allowance",
      merchantId: primary,
      expectedMaxCalls: 3,
      maxCalls: 5,
      reason: "Synthetic call allowance",
    }),
    "raised",
  );
  const fourth = await reserved(primary, "a4", 200);
  const settled = await credit.settle(primary, fourth.reservationId, 0);
  assert.equal(settled.status, "settled");
  if (settled.status === "settled") assert.equal(settled.replay, false);
  const settledReplay = await credit.settle(primary, fourth.reservationId, 0);
  assert.equal(settledReplay.status, "settled");
  if (settledReplay.status === "settled") assert.equal(settledReplay.replay, true);

  const over = await reserved(primary, "over", 100);
  expectStatus(await credit.settle(primary, over.reservationId, 101), "invalid_usage");
  const overRow = (
    await database.pool.query<{ settled: boolean; charged_micro_usd: string }>(
      "select settled, charged_micro_usd from merchant_runtime_reservations where id = $1",
      [over.reservationId],
    )
  ).rows[0];
  assert.equal(overRow?.settled, false);
  assert.equal(Number(overRow?.charged_micro_usd), 100);
  const halted = await snapshot(primary);
  assert.equal(halted.halted, true);
  assert.equal(halted.chargedMicroUsd, 700);
  assert.equal(halted.unsettledCalls, 4);
  expectStatus(await credit.reserve(primary, "after-halt", 1), "halted");
  const inFlight = await reserved(primary, "a1", 200);
  assert.equal(inFlight.replay, true);
  expectStatus(await credit.settle(primary, first.reservationId, 50), "settled");
  expectStatus(await credit.settle(primary, over.reservationId, 100), "settled");
  const reconciled = await snapshot(primary);
  assert.equal(reconciled.halted, true);
  assert.equal(reconciled.chargedMicroUsd, 550);
  assert.equal(reconciled.unsettledCalls, 2);
  assert.equal(reconciled.availableMicroUsd, 350);
  const beforeUnknown = await eventKinds(primary);
  expectStatus(await credit.settle(primary, crypto.randomUUID(), 0), "invalid_usage");
  assert.deepEqual(await eventKinds(primary), beforeUnknown);
  expectStatus(await install(primary, 1000, 100, 5), "unchanged");
  expectStatus(await install(primary, 5000, 100, 5), "conflict");
  expectStatus(
    await applyRuntimeCreditCommand(database.db, {
      operation: "halt",
      merchantId: primary,
      reason: "Synthetic emergency stop",
    }),
    "halted",
  );
  const finalPrimary = await snapshot(primary);
  assert.equal(finalPrimary.ceilingMicroUsd, 1000);
  assert.equal(finalPrimary.maxCalls, 5);
  assert.equal(finalPrimary.halted, true);
  assert.deepEqual((await eventKinds(primary)).sort(), [
    "call_allowance_raised",
    "installed",
    "invalid_usage",
  ]);
  const restarted = createRuntimeCredit(database.db);
  const restartedShot = await restarted.snapshot(primary);
  assert.equal(restartedShot.status, "ok");
  if (restartedShot.status === "ok") assert.equal(restartedShot.chargedMicroUsd, 550);

  const racedInstall = await createMerchant("credit-install-race");
  const installed = await Promise.all([
    install(racedInstall, 100, 0, 5),
    install(racedInstall, 100, 0, 5),
  ]);
  assert.deepEqual(installed.map((result) => result.status).sort(), ["installed", "unchanged"]);
  assert.deepEqual(await eventKinds(racedInstall), ["installed"]);

  const raced = await createMerchant("credit-race");
  expectStatus(await install(raced, 100, 0, 10), "installed");
  const race = await Promise.all([
    credit.reserve(raced, "left", 60),
    credit.reserve(raced, "right", 60),
  ]);
  assert.deepEqual(race.map((result) => result.status).sort(), ["exhausted", "reserved"]);
  const racedShot = await snapshot(raced);
  assert.equal(racedShot.calls, 1);
  assert.equal(racedShot.chargedMicroUsd, 60);
  assert.equal(racedShot.availableMicroUsd, 40);

  const sameKey = await createMerchant("credit-same-key");
  expectStatus(await install(sameKey, 100, 0, 5), "installed");
  const shared = await Promise.all([
    credit.reserve(sameKey, "shared", 40),
    credit.reserve(sameKey, "shared", 40),
  ]);
  assert.equal(shared[0]?.status, "reserved");
  assert.equal(shared[1]?.status, "reserved");
  if (shared[0]?.status === "reserved" && shared[1]?.status === "reserved")
    assert.equal(shared[0].reservationId, shared[1].reservationId);
  assert.equal((await snapshot(sameKey)).calls, 1);

  const other = await createMerchant("credit-other");
  expectStatus(await install(other, 1000, 0, 10), "installed");
  const owned = await reserved(raced, "shared-key", 10);
  const otherOwned = await reserved(other, "shared-key", 10);
  assert.notEqual(owned.reservationId, otherOwned.reservationId);
  expectStatus(await credit.settle(other, owned.reservationId, 0), "invalid_usage");
  const racedAfter = await snapshot(raced);
  assert.equal(racedAfter.halted, false);
  assert.equal(racedAfter.chargedMicroUsd, 70);
  const otherAfter = await snapshot(other);
  assert.equal(otherAfter.halted, true);
  assert.equal(otherAfter.calls, 1);
  assert.equal(otherAfter.chargedMicroUsd, 10);
  assert.deepEqual(await eventKinds(other), ["installed", "invalid_usage"]);

  const buffer = await createMerchant("credit-buffer");
  expectStatus(await install(buffer, 100, 40, 5), "installed");
  expectStatus(await credit.reserve(buffer, "too-large", 61), "exhausted");
  assert.equal((await snapshot(buffer)).calls, 0);
  const buffered = await reserved(buffer, "fits", 60);
  assert.equal((await snapshot(buffer)).availableMicroUsd, 0);
  expectStatus(await credit.settle(buffer, buffered.reservationId, 10), "settled");
  assert.equal((await snapshot(buffer)).availableMicroUsd, 50);
  expectStatus(await credit.settle(buffer, buffered.reservationId, 11), "invalid_usage");
  const conflicted = await snapshot(buffer);
  assert.equal(conflicted.halted, true);
  assert.equal(conflicted.chargedMicroUsd, 10);
  assert.equal(conflicted.availableMicroUsd, 50);

  const replaced = await createMerchant("credit-replace");
  expectStatus(await install(replaced, 100, 0, 2), "installed");
  expectStatus(await install(replaced, 500, 0, 9), "conflict");
  assert.equal((await snapshot(replaced)).ceilingMicroUsd, 100);
  assert.equal((await snapshot(replaced)).maxCalls, 2);
  await assert.rejects(() =>
    credit.raiseCallAllowance({
      operation: "raise-call-allowance",
      merchantId: replaced,
      expectedMaxCalls: 2,
      maxCalls: 2,
      reason: "not an increase",
    }),
  );

  const stopped = await createMerchant("credit-stop");
  expectStatus(await install(stopped, 100, 0, 2), "installed");
  const halt = await credit.halt({
    operation: "halt",
    merchantId: stopped,
    reason: "Synthetic emergency stop",
  });
  assert.equal(halt.status, "halted");
  if (halt.status === "halted") assert.equal(halt.replay, false);
  const haltReplay = await credit.halt({
    operation: "halt",
    merchantId: stopped,
    reason: "Synthetic emergency stop",
  });
  assert.equal(haltReplay.status, "halted");
  if (haltReplay.status === "halted") assert.equal(haltReplay.replay, true);
  expectStatus(
    await applyRuntimeCreditCommand(database.db, {
      operation: "halt",
      merchantId: stopped,
      reason: "Synthetic emergency stop",
    }),
    "halted",
  );
  expectStatus(await credit.reserve(stopped, "blocked", 1), "halted");
  assert.deepEqual(await eventKinds(stopped), ["halted", "installed"]);

  const unknown = await createMerchant("credit-unknown");
  expectStatus(await install(unknown, 100, 0, 2), "installed");
  expectStatus(await credit.settle(unknown, crypto.randomUUID(), 0), "invalid_usage");
  assert.equal((await snapshot(unknown)).halted, true);
  assert.equal((await snapshot(unknown)).calls, 0);
  assert.deepEqual(await eventKinds(unknown), ["installed", "invalid_usage"]);

  const marker = `runtime-credit-smoke-marker-${runId}`;
  const commandConflict = await runCommand({
    operation: "install",
    merchantId: replaced,
    ceilingMicroUsd: 900,
    nonTokenReserveMicroUsd: 0,
    maxCalls: 2,
    reason: marker,
  });
  assert.equal(commandConflict.code, 1);
  assert.equal(commandConflict.err, `${JSON.stringify({ status: "conflict" })}\n`);
  assert.equal(commandConflict.out, "");
  assert.equal(commandConflict.err.includes(marker), false);
  const commandSnapshot = await runCommand({ operation: "snapshot", merchantId: buffer });
  assert.equal(commandSnapshot.code, 0);
  assert.equal(commandSnapshot.err, "");
  assert.equal(JSON.parse(commandSnapshot.out).availableMicroUsd, 50);
  assert.equal((await snapshot(replaced)).ceilingMicroUsd, 100);

  console.info(
    "Runtime credit smoke passed: merchant isolation, immutable ceilings, reservation replay, call and money caps, halt, uncertain settlement and command refusal.",
  );
} finally {
  try {
    if (ids.length) {
      await database.pool.query(
        "delete from merchant_runtime_reservations where merchant_id = any($1::uuid[])",
        [ids],
      );
      await database.pool.query(
        "delete from merchant_runtime_budget_events where merchant_id = any($1::uuid[])",
        [ids],
      );
      await database.pool.query(
        "delete from merchant_runtime_budgets where merchant_id = any($1::uuid[])",
        [ids],
      );
      await database.pool.query("delete from merchants where id = any($1::uuid[])", [ids]);
    }
  } finally {
    await database.close();
  }
}
