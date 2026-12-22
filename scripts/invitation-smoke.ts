import assert from "node:assert/strict";
import { readEnvironment } from "@fcom/config";
import {
  invitationCreatedSchema,
  invitationPageSchema,
  merchantAccessSchema,
} from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { buildApp } from "../apps/api/src/app.ts";
import { createAuth } from "../apps/api/src/auth.ts";
import { createInvitations, staffInvitationLifetimeMs } from "../apps/api/src/invitations.ts";
import { createMerchantAccess } from "../apps/api/src/merchant-access.ts";
import { provisionStaff } from "../apps/api/src/provision-staff.ts";
import { createTeamAdministration } from "../apps/api/src/team.ts";

// Isolated migrated PostgreSQL only. Accounts, tokens and passwords are synthetic.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Invitation smoke database connection failed"));
const origin = "http://localhost:5173";
const runId = crypto.randomUUID();
const password = `synthetic-${runId}`;
const invitedPassword = `invited-${runId}-password`;
const ids: { userId: string; merchantId: string }[] = [];
const app = buildApp({
  pingDatabase: database.ping,
  logLevel: "silent",
  team: createTeamAdministration(database.db),
  invitations: createInvitations(database.db),
  staff: {
    auth: createAuth(database.db, {
      APP_ORIGIN: origin,
      AUTH_SECRET: "synthetic-smoke-secret-at-least-thirty-two-characters",
    }),
    merchants: createMerchantAccess(database.db),
    origin,
  },
});

function cookieOf(response: Awaited<ReturnType<typeof signIn>>) {
  assert.equal(response.statusCode, 200);
  const cookies = response.headers["set-cookie"];
  const values = typeof cookies === "string" ? [cookies] : (cookies ?? []);
  return values.map((value) => value.split(";")[0]).join("; ");
}
const signIn = (email: string, secret = password, ip = "192.0.2.40") =>
  app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    remoteAddress: ip,
    headers: { origin },
    payload: { email, password: secret },
  });
const accept = (
  token: string,
  body: { name?: string; password?: string } = {},
  ip = "192.0.2.41",
) =>
  app.inject({
    method: "POST",
    url: "/api/team/invitations/accept",
    remoteAddress: ip,
    headers: { origin },
    payload: {
      token,
      name: body.name ?? "Invited Staff",
      password: body.password ?? invitedPassword,
    },
  });

try {
  const owner = await provisionStaff(database.db, {
    name: "Invitation Owner",
    email: `owner-${runId}@example.invalid`,
    password,
    merchantName: "Invitation merchant",
  });
  ids.push(owner);
  const other = await provisionStaff(database.db, {
    name: "Other Owner",
    email: `other-${runId}@example.invalid`,
    password,
    merchantName: "Other invitation merchant",
  });
  ids.push(other);
  const ownerCookie = cookieOf(await signIn(`owner-${runId}@example.invalid`));
  const otherCookie = cookieOf(
    await signIn(`other-${runId}@example.invalid`, password, "192.0.2.42"),
  );
  const staff = await provisionStaff(database.db, {
    name: "Existing Staff",
    email: `staff-${runId}@example.invalid`,
    password,
    merchantId: owner.merchantId,
  });
  ids.push(staff);
  const staffCookie = cookieOf(
    await signIn(`staff-${runId}@example.invalid`, password, "192.0.2.43"),
  );
  const inviteUrl = `/api/merchants/${owner.merchantId}/team/invitations`;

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
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: inviteUrl,
        headers: { origin, cookie: staffCookie },
        payload: { email: `new-${runId}@example.invalid` },
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ url: inviteUrl, headers: { cookie: otherCookie } })).statusCode,
    404,
  );
  const memberConflict = await app.inject({
    method: "POST",
    url: inviteUrl,
    headers: { origin, cookie: ownerCookie },
    payload: { email: `STAFF-${runId}@example.invalid` },
  });
  assert.equal(memberConflict.statusCode, 409);
  assert.equal(memberConflict.body.includes(`staff-${runId}`), false);

  const created = await app.inject({
    method: "POST",
    url: inviteUrl,
    headers: { origin, cookie: ownerCookie },
    payload: { email: `New-${runId}@example.invalid`, role: "owner" },
  });
  assert.equal(created.statusCode, 400);
  const invitation = invitationCreatedSchema.parse(
    (
      await app.inject({
        method: "POST",
        url: inviteUrl,
        headers: { origin, cookie: ownerCookie },
        payload: { email: `New-${runId}@example.invalid` },
      })
    ).json(),
  );
  assert.equal(invitation.email, `new-${runId}@example.invalid`);
  const duplicate = await app.inject({
    method: "POST",
    url: inviteUrl,
    headers: { origin, cookie: ownerCookie },
    payload: { email: invitation.email },
  });
  assert.equal(duplicate.statusCode, 409);
  const listed = invitationPageSchema.parse(
    (await app.inject({ url: inviteUrl, headers: { cookie: ownerCookie } })).json(),
  );
  assert.equal(listed.items.length, 1);
  assert.equal(JSON.stringify(listed).includes(invitation.token), false);

  const [first, second] = await Promise.all([
    accept(invitation.token, {}, "192.0.2.21"),
    accept(invitation.token, {}, "192.0.2.22"),
  ]);
  const statuses = [first.statusCode, second.statusCode].sort();
  assert.deepEqual(statuses, [200, 400]);
  const invitedCookie = cookieOf(await signIn(invitation.email, invitedPassword, "192.0.2.44"));
  const access = merchantAccessSchema.parse(
    (
      await app.inject({
        url: `/api/merchants/${owner.merchantId}`,
        headers: { cookie: invitedCookie },
      })
    ).json(),
  );
  assert.equal(access.role, "staff");
  assert.equal(
    (
      await app.inject({
        url: `/api/merchants/${other.merchantId}`,
        headers: { cookie: invitedCookie },
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        method: "DELETE",
        url: `${inviteUrl}/${invitation.invitationId}`,
        headers: { origin, cookie: ownerCookie },
      })
    ).statusCode,
    409,
  );

  const returning = await app.inject({
    method: "POST",
    url: inviteUrl,
    headers: { origin, cookie: ownerCookie },
    payload: { email: `other-${runId}@example.invalid` },
  });
  const returningInvitation = invitationCreatedSchema.parse(returning.json());
  assert.equal(
    (await accept(returningInvitation.token, { password: invitedPassword }, "192.0.2.45"))
      .statusCode,
    401,
  );
  assert.equal(
    (await accept(returningInvitation.token, { password }, "192.0.2.48")).statusCode,
    200,
  );
  const otherAccess = merchantAccessSchema.parse(
    (
      await app.inject({
        url: `/api/merchants/${owner.merchantId}`,
        headers: { cookie: otherCookie },
      })
    ).json(),
  );
  assert.equal(otherAccess.role, "staff");
  assert.equal(
    (await signIn(`other-${runId}@example.invalid`, password, "192.0.2.46")).statusCode,
    200,
  );

  const revoked = invitationCreatedSchema.parse(
    (
      await app.inject({
        method: "POST",
        url: inviteUrl,
        headers: { origin, cookie: ownerCookie },
        payload: { email: `revoked-${runId}@example.invalid` },
      })
    ).json(),
  );
  assert.equal(
    (
      await app.inject({
        method: "DELETE",
        url: `${inviteUrl}/${revoked.invitationId}`,
        headers: { origin, cookie: ownerCookie },
      })
    ).statusCode,
    204,
  );
  assert.equal(
    (
      await app.inject({
        method: "DELETE",
        url: `${inviteUrl}/${revoked.invitationId}`,
        headers: { origin, cookie: ownerCookie },
      })
    ).statusCode,
    204,
  );
  assert.equal((await accept(revoked.token, {}, "192.0.2.47")).statusCode, 400);

  for (let attempt = 0; attempt < 5; attempt += 1)
    assert.equal((await accept("B".repeat(43), {}, "192.0.2.77")).statusCode, 400);
  assert.equal((await accept("B".repeat(43), {}, "192.0.2.77")).statusCode, 429);
  await database.pool.query(
    "update invitation_accept_rates set window_started_at = now() - interval '2 minutes' where key = $1",
    ["invitation-accept:192.0.2.77"],
  );
  const afterWindow = invitationCreatedSchema.parse(
    (
      await app.inject({
        method: "POST",
        url: inviteUrl,
        headers: { origin, cookie: ownerCookie },
        payload: { email: `after-window-${runId}@example.invalid` },
      })
    ).json(),
  );
  assert.equal((await accept(afterWindow.token, {}, "192.0.2.77")).statusCode, 200);

  let current = new Date();
  const clocked = createInvitations(database.db, { now: () => current });
  const expiring = await clocked.create(owner.merchantId, owner.userId, {
    email: `expired-${runId}@example.invalid`,
  });
  assert.equal(expiring.status, "created");
  if (expiring.status !== "created") throw new Error("Expiring invitation missing");
  current = new Date(current.getTime() + staffInvitationLifetimeMs + 1000);
  assert.equal(
    (
      await clocked.accept(
        { token: expiring.token, name: "Expired Staff", password: invitedPassword },
        `smoke-expiry-${runId}`,
      )
    ).status,
    "unavailable",
  );
  const replacement = await clocked.create(owner.merchantId, owner.userId, {
    email: `expired-${runId}@example.invalid`,
  });
  assert.equal(replacement.status, "created");
  if (replacement.status !== "created") throw new Error("Replacement invitation missing");
  assert.notEqual(replacement.token, expiring.token);
  assert.equal(
    (
      await clocked.accept(
        { token: replacement.token, name: "Expired Staff", password: invitedPassword },
        `smoke-expiry-${runId}`,
      )
    ).status,
    "accepted",
  );

  const joined = await database.pool.query(
    "select id from auth_user where email = any($1::text[])",
    [
      [
        invitation.email,
        `after-window-${runId}@example.invalid`,
        `expired-${runId}@example.invalid`,
      ],
    ],
  );
  for (const row of joined.rows) ids.push({ userId: String(row.id), merchantId: owner.merchantId });

  console.info(
    "Invitation smoke passed: owner-only tokens, one-time acceptance, existing-account attachment, revocation, rate limit and expiry.",
  );
} finally {
  try {
    await database.pool.query(
      "delete from invitation_accept_rates where key like 'invitation-accept:192.0.2.%' or key like $1",
      [`smoke-expiry-${runId}%`],
    );
    if (ids.length) {
      await database.pool.query(
        "delete from staff_invitations where merchant_id = any($1::uuid[])",
        [ids.map((id) => id.merchantId)],
      );
      await database.pool.query("delete from auth_user where id = any($1::text[])", [
        ids.map((id) => id.userId),
      ]);
      await database.pool.query("delete from merchants where id = any($1::uuid[])", [
        [...new Set(ids.map((id) => id.merchantId))],
      ]);
    }
  } finally {
    await app.close();
    await database.close();
  }
}
