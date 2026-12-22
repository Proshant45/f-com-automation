import assert from "node:assert/strict";
import { readEnvironment } from "@fcom/config";
import { merchantAccessSchema, staffSessionSchema, teamPageSchema } from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { buildApp } from "../apps/api/src/app.ts";
import { createAuth } from "../apps/api/src/auth.ts";
import type { AuthMail } from "../apps/api/src/auth-mailer.ts";
import { createMerchantAccess } from "../apps/api/src/merchant-access.ts";
import { provisionStaff } from "../apps/api/src/provision-staff.ts";
import { createTeamAdministration } from "../apps/api/src/team.ts";

// Use only an isolated test database. All identities and credentials are synthetic.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Authentication smoke database connection error"));
const origin = "http://localhost:5173";
const authConfig = {
  APP_ORIGIN: origin,
  AUTH_SECRET: "synthetic-smoke-secret-at-least-thirty-two-characters",
};
const sentMail: AuthMail[] = [];
const mailer = {
  async send(message: AuthMail) {
    sentMail.push(message);
  },
};
function makeApp(emailDelivery = false) {
  return buildApp({
    pingDatabase: database.ping,
    logLevel: "silent",
    team: createTeamAdministration(database.db),
    staff: {
      auth: createAuth(database.db, authConfig, emailDelivery ? mailer : undefined),
      merchants: createMerchantAccess(database.db),
      origin,
      emailDelivery,
    },
  });
}
const app = makeApp(true);
const restarted = makeApp();
const runId = crypto.randomUUID();
const emailA = `a-${runId}@example.invalid`;
const emailB = `b-${runId}@example.invalid`;
const password = `synthetic-${runId}`;
const ids: { userId: string; merchantId: string }[] = [];
const paginationUserIds: string[] = [];
const address = "192.0.2.123";
const signIn = (email: string, secret = password, ip = address) =>
  app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    remoteAddress: ip,
    headers: { origin, "x-forwarded-for": "203.0.113.10", "x-fcom-client-ip": "203.0.113.11" },
    payload: { email, password: secret },
  });
function cookieOf(response: Awaited<ReturnType<typeof signIn>>) {
  assert.equal(response.statusCode, 200, "Sign-in must succeed");
  const cookies = response.headers["set-cookie"];
  const values = typeof cookies === "string" ? [cookies] : (cookies ?? []);
  assert(values.some((value) => value.includes("HttpOnly") && value.includes("SameSite=Lax")));
  return values.map((value) => value.split(";")[0]).join("; ");
}

try {
  const a = await provisionStaff(database.db, {
    name: "Synthetic Owner A",
    email: emailA,
    password,
    merchantName: "Smoke merchant A",
  });
  ids.push(a);
  const b = await provisionStaff(database.db, {
    name: "Synthetic Owner B",
    email: emailB,
    password,
    merchantName: "Smoke merchant B",
  });
  ids.push(b);
  const staffEmail = `staff-${runId}@example.invalid`;
  const staff = await provisionStaff(database.db, {
    name: "Synthetic Staff",
    email: staffEmail,
    password,
    merchantId: a.merchantId,
  });
  ids.push(staff);

  assert.equal((await app.inject("/api/session")).statusCode, 401);
  assert.equal((await app.inject(`/api/merchants/${a.merchantId}`)).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin },
        payload: { name: "Intruder", email: "intruder@example.invalid", password },
      })
    ).statusCode,
    404,
  );
  for (const requestOrigin of [undefined, "https://attacker.invalid"]) {
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: requestOrigin ? { origin: requestOrigin } : {},
          payload: { email: emailA, password },
        })
      ).statusCode,
      403,
    );
  }
  assert.equal((await signIn(emailA, "incorrect-password")).statusCode, 401);
  const cookieA = cookieOf(await signIn(emailA));
  const cookieB = cookieOf(await signIn(emailB));
  const cookieStaff = cookieOf(await signIn(staffEmail));
  const identity = await app.inject({ url: "/api/session", headers: { cookie: cookieA } });
  assert.equal(identity.headers["cache-control"], "no-store");
  assert.deepEqual(staffSessionSchema.parse(identity.json()).merchants, [
    { id: a.merchantId, name: "Smoke merchant A", role: "owner" },
  ]);
  assert(!identity.body.includes("token") && !identity.body.includes(emailA));
  assert.equal(staffSessionSchema.parse(identity.json()).user.emailVerified, false);
  const recoveryEmail = `recovery-${runId}@example.invalid`;
  const recovery = await provisionStaff(database.db, {
    name: "Recovery Staff",
    email: recoveryEmail,
    password,
    merchantId: a.merchantId,
  });
  ids.push(recovery);
  const recoverySessions = [
    cookieOf(await signIn(recoveryEmail, password, "192.0.2.88")),
    cookieOf(await signIn(recoveryEmail, password, "192.0.2.89")),
  ];
  const resetIp = `192.0.2.${(Number.parseInt(runId.slice(0, 2), 16) % 50) + 150}`;
  const resetUrl = "/api/auth/request-password-reset";
  assert.equal(
    (
      await restarted.inject({
        method: "POST",
        url: resetUrl,
        headers: { origin },
        payload: { email: recoveryEmail },
      })
    ).statusCode,
    503,
  );
  const unknownReset = await app.inject({
    method: "POST",
    url: resetUrl,
    remoteAddress: resetIp,
    headers: { origin },
    payload: { email: `missing-${runId}@example.invalid` },
  });
  assert.equal(unknownReset.statusCode, 200);
  assert.equal(unknownReset.body.includes("missing-"), false);
  assert.equal(sentMail.length, 0);
  const requested = await app.inject({
    method: "POST",
    url: resetUrl,
    remoteAddress: resetIp,
    headers: { origin },
    payload: { email: recoveryEmail.toUpperCase() },
  });
  assert.equal(requested.statusCode, 200);
  assert.equal(requested.body.includes(recoveryEmail), false);
  const resetMail = sentMail.at(-1);
  assert.equal(resetMail?.purpose, "reset");
  assert.equal(resetMail?.to, recoveryEmail);
  const resetToken = new URL(resetMail?.url ?? "http://localhost/").hash.slice("#reset=".length);
  const newPassword = `${password}-reset`;
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        remoteAddress: "192.0.2.91",
        headers: { origin },
        payload: { token: decodeURIComponent(resetToken), newPassword },
      })
    ).statusCode,
    200,
  );
  for (const cookie of recoverySessions) {
    assert.equal(
      (await app.inject({ url: "/api/session", headers: { cookie } })).statusCode,
      401,
      "Password reset revokes every earlier session",
    );
    assert.equal(
      (await restarted.inject({ url: `/api/merchants/${a.merchantId}`, headers: { cookie } }))
        .statusCode,
      401,
      "Revocation is durable across auth instances",
    );
  }
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        remoteAddress: "192.0.2.91",
        headers: { origin },
        payload: { token: decodeURIComponent(resetToken), newPassword: `${newPassword}-replay` },
      })
    ).statusCode,
    400,
    "A consumed reset link cannot change the password again",
  );
  assert.equal((await signIn(recoveryEmail, password, "192.0.2.92")).statusCode, 401);
  const recoveryCookie = cookieOf(await signIn(recoveryEmail, newPassword, "192.0.2.93"));
  const verification = await app.inject({
    method: "POST",
    url: "/api/auth/send-verification-email",
    remoteAddress: "192.0.2.94",
    headers: { origin, cookie: recoveryCookie, "content-type": "application/json" },
    payload: {},
  });
  assert.equal(verification.statusCode, 200);
  const verifyMail = sentMail.at(-1);
  assert.equal(verifyMail?.purpose, "verify");
  const verifyToken = decodeURIComponent(
    new URL(verifyMail?.url ?? "http://localhost/").hash.slice("#verify=".length),
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/verify-email",
        remoteAddress: "192.0.2.95",
        headers: { origin, cookie: recoveryCookie },
        payload: { token: verifyToken },
      })
    ).statusCode,
    200,
  );
  assert.equal(
    staffSessionSchema.parse(
      (await app.inject({ url: "/api/session", headers: { cookie: recoveryCookie } })).json(),
    ).user.emailVerified,
    true,
  );
  const getMerchant = (id: string, cookie: string) =>
    app.inject({ url: `/api/merchants/${id}`, headers: { cookie, "x-merchant-id": b.merchantId } });
  assert.equal((await getMerchant(a.merchantId, cookieA)).statusCode, 200);
  assert.equal((await getMerchant(b.merchantId, cookieA)).statusCode, 404);
  assert.equal((await getMerchant(a.merchantId, cookieB)).statusCode, 404);
  assert.equal((await getMerchant(b.merchantId, cookieB)).statusCode, 200);
  assert.equal((await getMerchant("invalid", cookieA)).statusCode, 400);
  assert.equal((await getMerchant(crypto.randomUUID(), cookieA)).statusCode, 404);
  assert.equal(
    merchantAccessSchema.parse((await getMerchant(a.merchantId, cookieStaff)).json()).role,
    "staff",
  );
  assert.equal(
    (await restarted.inject({ url: "/api/session", headers: { cookie: cookieA } })).statusCode,
    200,
    "Session must survive a new auth instance",
  );
  assert.equal(
    (await app.inject({ url: "/api/session", headers: { cookie: `${cookieA}tampered` } }))
      .statusCode,
    401,
  );

  const teamUrl = `/api/merchants/${a.merchantId}/team`;
  const teamResponse = await app.inject({ url: teamUrl, headers: { cookie: cookieA } });
  assert.equal(teamResponse.statusCode, 200);
  const team = teamPageSchema.parse(teamResponse.json());
  assert.deepEqual(
    new Set(team.items.map((item) => item.userId)),
    new Set([a.userId, staff.userId, recovery.userId]),
  );
  assert(!teamResponse.body.includes(emailA));
  for (const cookie of [cookieStaff, cookieB])
    assert.equal((await app.inject({ url: teamUrl, headers: { cookie } })).statusCode, 404);
  paginationUserIds.push(...Array.from({ length: 53 }, () => crypto.randomUUID()));
  await database.pool.query(
    "insert into auth_user (id, name, email) select id, 'Synthetic paginated staff', id || '@example.invalid' from unnest($1::text[]) as id",
    [paginationUserIds],
  );
  await database.pool.query(
    "insert into merchant_memberships (merchant_id, user_id, role) select $1, id, 'staff' from unnest($2::text[]) as id",
    [a.merchantId, paginationUserIds],
  );
  const firstPage = teamPageSchema.parse(
    (await app.inject({ url: teamUrl, headers: { cookie: cookieA } })).json(),
  );
  assert.equal(firstPage.items.length, 50);
  assert(firstPage.nextCursor);
  const secondPage = teamPageSchema.parse(
    (
      await app.inject({
        url: `${teamUrl}?cursor=${encodeURIComponent(firstPage.nextCursor)}`,
        headers: { cookie: cookieA },
      })
    ).json(),
  );
  assert.equal(secondPage.items.length, 6);
  assert.equal(secondPage.nextCursor, null);
  assert.deepEqual(
    new Set([...firstPage.items, ...secondPage.items].map((item) => item.userId)),
    new Set([a.userId, staff.userId, recovery.userId, ...paginationUserIds]),
  );
  const remove = (targetId: string, cookie = cookieA, requestOrigin: string | undefined = origin) =>
    app.inject({
      method: "DELETE",
      url: `${teamUrl}/${targetId}`,
      headers: { cookie, ...(requestOrigin === undefined ? {} : { origin: requestOrigin }) },
    });
  assert.equal((await remove(a.userId)).statusCode, 409);
  assert.equal((await remove(staff.userId, cookieStaff)).statusCode, 404);
  assert.equal((await remove(staff.userId, cookieB)).statusCode, 404);
  assert.equal((await remove(staff.userId, cookieA, "https://attacker.invalid")).statusCode, 403);
  await database.pool.query(
    "update merchant_memberships set role = 'owner' where merchant_id = $1 and user_id = $2",
    [a.merchantId, staff.userId],
  );
  assert.equal((await remove(staff.userId)).statusCode, 409, "Another owner is protected too");
  await database.pool.query(
    "update merchant_memberships set role = 'staff' where merchant_id = $1 and user_id = $2",
    [a.merchantId, staff.userId],
  );
  await database.pool.query(
    "update merchant_memberships set role = 'staff' where merchant_id = $1 and user_id = $2",
    [a.merchantId, a.userId],
  );
  assert.equal((await app.inject({ url: teamUrl, headers: { cookie: cookieA } })).statusCode, 404);
  assert.equal(
    (await remove(staff.userId)).statusCode,
    404,
    "A cached owner session cannot grant removal",
  );
  await database.pool.query(
    "update merchant_memberships set role = 'owner' where merchant_id = $1 and user_id = $2",
    [a.merchantId, a.userId],
  );
  // Membership is read again even while the session is valid. Concurrent replays
  // remove only the selected merchant membership and remain idempotent.
  await database.pool.query(
    "insert into merchant_memberships (merchant_id, user_id, role) values ($1, $2, 'staff')",
    [b.merchantId, staff.userId],
  );
  assert.deepEqual(
    (await Promise.all([remove(staff.userId), remove(staff.userId)])).map(
      (response) => response.statusCode,
    ),
    [204, 204],
  );
  assert.equal((await getMerchant(a.merchantId, cookieStaff)).statusCode, 404);
  assert.equal((await getMerchant(b.merchantId, cookieStaff)).statusCode, 200);
  await database.pool.query(
    "delete from merchant_memberships where merchant_id = $1 and user_id = $2",
    [b.merchantId, staff.userId],
  );
  assert.deepEqual(
    staffSessionSchema.parse(
      (await app.inject({ url: "/api/session", headers: { cookie: cookieStaff } })).json(),
    ).merchants,
    [],
  );
  const signOut = await app.inject({
    method: "POST",
    url: "/api/auth/sign-out",
    remoteAddress: address,
    headers: { origin, cookie: cookieA },
    payload: {},
  });
  assert.equal(signOut.statusCode, 200);
  assert.equal(
    (await app.inject({ url: "/api/session", headers: { cookie: cookieA } })).statusCode,
    401,
  );
  await database.pool.query(
    "update auth_session set expires_at = now() - interval '1 minute' where user_id = $1",
    [b.userId],
  );
  assert.equal((await getMerchant(b.merchantId, cookieB)).statusCode, 401);

  // A duplicate account cannot leave an orphan merchant behind.
  const before = await database.pool.query("select count(*)::int as count from merchants");
  await assert.rejects(() =>
    provisionStaff(database.db, {
      name: "Duplicate",
      email: emailA.toUpperCase(),
      password,
      merchantName: "Must roll back",
    }),
  );
  const after = await database.pool.query("select count(*)::int as count from merchants");
  assert.deepEqual(after.rows, before.rows);
  await assert.rejects(() =>
    provisionStaff(database.db, {
      name: "Invalid membership",
      email: `orphan-${runId}@example.invalid`,
      password,
      merchantId: crypto.randomUUID(),
    }),
  );
  const orphan = await database.pool.query("select id from auth_user where email = $1", [
    `orphan-${runId}@example.invalid`,
  ]);
  assert.equal(orphan.rowCount, 0);
  await assert.rejects(() =>
    provisionStaff(database.db, {
      name: "Invalid",
      email: "invalid",
      password: "short",
      merchantName: "Invalid",
    }),
  );

  // Trusted socket IP, not spoofed request headers, determines the rate bucket.
  for (let attempt = 0; attempt < 5; attempt++)
    assert.equal((await signIn(emailB, "incorrect-password", "192.0.2.124")).statusCode, 401);
  assert.equal((await signIn(emailB, password, "192.0.2.124")).statusCode, 429);
  console.info(
    "Auth smoke passed: real sign-in, session persistence/expiry/logout, origin checks, merchant isolation, owner-only team listing/revocation, concurrent removal, provisioning rollback and rate limiting.",
  );
} finally {
  try {
    if (paginationUserIds.length)
      await database.pool.query("delete from auth_user where id = any($1::text[])", [
        paginationUserIds,
      ]);
    for (const id of ids.reverse()) {
      await database.pool.query("delete from auth_user where id = $1", [id.userId]);
      await database.pool.query("delete from merchants where id = $1", [id.merchantId]);
    }
    await database.pool.query("delete from auth_rate_limit where key like '192.0.2.%'");
  } finally {
    await Promise.allSettled([app.close(), restarted.close(), database.close()]);
  }
}
