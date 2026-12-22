import assert from "node:assert/strict";
import { readEnvironment } from "@fcom/config";
import { merchantCreationResultSchema, staffSessionSchema } from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { buildApp } from "../apps/api/src/app.ts";
import { createAuth } from "../apps/api/src/auth.ts";
import type { AuthMail } from "../apps/api/src/auth-mailer.ts";
import { createMerchantAccess } from "../apps/api/src/merchant-access.ts";
import { createMerchantOnboarding } from "../apps/api/src/merchant-onboarding.ts";

// Isolated migrated PostgreSQL only. No provider requests or real customer data.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Onboarding smoke database connection failed"));
const origin = "http://localhost:5173";
const runId = crypto.randomUUID();
const emails = [`signup-${runId}@example.invalid`, `other-${runId}@example.invalid`];
const password = `synthetic-password-${runId}`;
const mail: AuthMail[] = [];
const onboarding = createMerchantOnboarding(database.db);
const app = buildApp({
  pingDatabase: database.ping,
  logLevel: "silent",
  onboarding,
  staff: {
    origin,
    emailDelivery: true,
    merchants: createMerchantAccess(database.db),
    auth: createAuth(
      database.db,
      {
        APP_ORIGIN: origin,
        AUTH_SECRET: "synthetic-onboarding-secret-at-least-thirty-two-characters",
      },
      {
        async send(message) {
          mail.push(message);
        },
      },
    ),
  },
});
const post = (url: string, payload: Record<string, unknown>, cookie?: string, ip = "192.0.2.190") =>
  app.inject({
    method: "POST",
    url,
    headers: { origin, ...(cookie ? { cookie } : {}) },
    remoteAddress: ip,
    payload,
  });
const body = { name: "Synthetic merchant owner", email: emails[0], password };

try {
  assert.deepEqual((await app.inject("/api/auth/registration")).json(), { available: true });
  assert.equal((await post("/api/auth/sign-up/email", body)).statusCode, 404);
  assert.equal(
    (await post("/api/auth/register", { ...body, emailVerified: true })).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/auth/register", payload: body })).statusCode,
    403,
  );
  const registered = await post("/api/auth/register", body);
  assert.equal(registered.statusCode, 200);
  assert.deepEqual(registered.json(), { success: true });
  assert.equal(registered.headers["set-cookie"], undefined);
  assert.equal(mail.length, 1);
  assert.equal(mail[0]?.purpose, "verify");
  const duplicate = await post("/api/auth/register", body);
  assert.equal(duplicate.statusCode, registered.statusCode);
  assert.equal(
    duplicate.body,
    registered.body,
    "Duplicate email must not disclose account existence",
  );
  assert.equal(mail.length, 1);
  const login = await post("/api/auth/sign-in/email", { email: emails[0], password });
  assert.equal(login.statusCode, 200);
  const cookies = login.headers["set-cookie"];
  const cookie = (typeof cookies === "string" ? [cookies] : (cookies ?? []))
    .map((value) => value.split(";")[0])
    .join("; ");
  assert(cookie);
  const initial = staffSessionSchema.parse(
    (await app.inject({ url: "/api/session", headers: { cookie } })).json(),
  );
  assert.equal(initial.user.emailVerified, false);
  assert.equal(initial.merchants.length, 0);
  const request = { actionId: crypto.randomUUID(), name: "Synthetic onboarding merchant" };
  assert.equal((await post("/api/merchants", request)).statusCode, 401);
  assert.equal((await post("/api/merchants", request, cookie)).statusCode, 403);
  assert.equal(
    (await post("/api/merchants", { ...request, merchantId: crypto.randomUUID() }, cookie))
      .statusCode,
    400,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/merchants",
        headers: { origin: "https://attacker.invalid", cookie },
        payload: request,
      })
    ).statusCode,
    403,
  );
  const verification = mail[0];
  assert(verification);
  const token = decodeURIComponent(new URL(verification.url).hash.slice("#verify=".length));
  assert.equal((await post("/api/auth/verify-email", { token })).statusCode, 200);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => post("/api/merchants", request, cookie)),
  );
  assert.equal(results.filter((result) => result.statusCode === 201).length, 1);
  assert.equal(results.filter((result) => result.statusCode === 200).length, 4);
  const created = merchantCreationResultSchema.parse(results[0]?.json());
  for (const result of results) assert.equal(result.json().merchant.id, created.merchant.id);
  assert.equal(created.merchant.role, "owner");
  assert.equal(
    (await post("/api/merchants", { ...request, name: "Changed name" }, cookie)).statusCode,
    409,
  );
  const session = staffSessionSchema.parse(
    (await app.inject({ url: "/api/session", headers: { cookie } })).json(),
  );
  assert.equal(session.user.emailVerified, true);
  assert.equal(session.merchants.length, 1);
  assert.equal(session.merchants[0]?.id, created.merchant.id);
  const quota = await database.pool.query(
    "select count(*) from merchant_runtime_budgets where merchant_id = $1",
    [created.merchant.id],
  );
  assert.equal(Number(quota.rows[0]?.count), 0, "Signup must grant no AI spending allowance");
  // Force a failure after merchant/membership insertion to prove that neither
  // partial access nor admission usage survives the transaction rollback.
  await database.pool.query(`create function fcom_smoke_reject_creation() returns trigger language plpgsql as $$
    begin
      if new.merchant_name = 'Synthetic rollback sentinel' then
        raise exception 'synthetic receipt failure';
      end if;
      return new;
    end $$`);
  try {
    await database.pool.query(`create trigger fcom_smoke_reject_creation
      before insert on merchant_creation_requests for each row
      execute function fcom_smoke_reject_creation()`);
    try {
      const failed = await post(
        "/api/merchants",
        { actionId: crypto.randomUUID(), name: "Synthetic rollback sentinel" },
        cookie,
      );
      assert.equal(failed.statusCode, 503);
      assert(!failed.body.includes("synthetic receipt failure"));
      const partial = await database.pool.query("select count(*) from merchants where name = $1", [
        "Synthetic rollback sentinel",
      ]);
      assert.equal(Number(partial.rows[0]?.count), 0);
      const admission = await database.pool.query(
        "select count from merchant_creation_rates where user_id = $1",
        [session.user.id],
      );
      assert.equal(admission.rows[0]?.count, 1);
      const access = staffSessionSchema.parse(
        (await app.inject({ url: "/api/session", headers: { cookie } })).json(),
      );
      assert.equal(access.merchants.length, 1);
    } finally {
      await database.pool.query(
        "drop trigger fcom_smoke_reject_creation on merchant_creation_requests",
      );
    }
  } finally {
    await database.pool.query("drop function fcom_smoke_reject_creation()");
  }
  assert.equal(
    (await post("/api/auth/register", { ...body, email: emails[1] }, undefined, "192.0.2.191"))
      .statusCode,
    200,
  );
  const other = await database.pool.query("select id from auth_user where email = $1", [emails[1]]);
  const otherId = String(other.rows[0]?.id);
  await database.pool.query("update auth_user set email_verified = true where id = $1", [otherId]);
  const otherResult = await onboarding.create(otherId, request);
  assert.equal(otherResult.status, "created");
  if (otherResult.status !== "created") throw new Error("Other merchant missing");
  assert.notEqual(
    otherResult.merchant.id,
    created.merchant.id,
    "Action IDs are scoped to the authenticated account",
  );
  assert.equal(
    (await app.inject({ url: `/api/merchants/${otherResult.merchant.id}`, headers: { cookie } }))
      .statusCode,
    404,
  );
  const raced = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      onboarding.create(session.user.id, {
        actionId: crypto.randomUUID(),
        name: `Rate merchant ${i}`,
      }),
    ),
  );
  assert.equal(raced.filter((value) => value.status === "created").length, 4);
  assert.equal(raced.filter((value) => value.status === "rate_limited").length, 4);
  assert.equal(
    (await post("/api/merchants", request, cookie)).statusCode,
    200,
    "Replays do not spend admission quota",
  );
  const future = createMerchantOnboarding(database.db, () => new Date(Date.now() + 61_000));
  assert.equal(
    (await future.create(session.user.id, { actionId: crypto.randomUUID(), name: "After window" }))
      .status,
    "created",
  );
  await database.pool.query(
    "delete from merchant_memberships where user_id = $1 and merchant_id = $2",
    [session.user.id, created.merchant.id],
  );
  assert.equal(
    (await post("/api/merchants", request, cookie)).statusCode,
    404,
    "A receipt cannot restore removed access",
  );
  await database.pool.query("update auth_user set email_verified = false where id = $1", [
    session.user.id,
  ]);
  assert.equal(
    (
      await post(
        "/api/merchants",
        { actionId: crypto.randomUUID(), name: "Unverified again" },
        cookie,
      )
    ).statusCode,
    403,
  );
  console.info(
    "Onboarding smoke passed: registration privacy, verification, atomic owner creation, concurrent idempotency, merchant isolation and admission limits.",
  );
} finally {
  try {
    const created = await database.pool.query(
      "select merchant_id from merchant_creation_requests where user_id in (select id from auth_user where email = any($1::text[]))",
      [emails],
    );
    await database.pool.query("delete from auth_user where email = any($1::text[])", [emails]);
    if (created.rows.length)
      await database.pool.query("delete from merchants where id = any($1::uuid[])", [
        created.rows.map((row) => String(row.merchant_id)),
      ]);
    await database.pool.query("delete from auth_rate_limit where key like '192.0.2.%'");
  } finally {
    await app.close();
    await database.close();
  }
}
