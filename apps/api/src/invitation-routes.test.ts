import { expect, test } from "bun:test";
import { buildApp } from "./app.ts";
import type { createInvitations } from "./invitations.ts";
import type { StaffServices } from "./staff-routes.ts";

const merchantId = "01e5c099-06ae-44e0-a13e-61ade02eed03";
const invitationId = "6d9c2a10-4b3e-4f7a-9c21-8e5b1a0d4c77";
const origin = "http://localhost:5173";
const root = `/api/merchants/${merchantId}/team/invitations`;

function setup() {
  const calls: unknown[][] = [];
  const staff: StaffServices = {
    origin,
    auth: {
      handler: async () => Response.json({}),
      api: { getSession: async () => ({ user: { id: "session-user", name: "Owner" } }) },
    },
    merchants: { listForUser: async () => [], findForUser: async () => null },
  };
  const invitations: ReturnType<typeof createInvitations> = {
    create: async (...args) => {
      calls.push(["create", ...args]);
      return {
        status: "created",
        invitationId,
        email: "staff@example.invalid",
        expiresAt: "2026-11-06T00:00:00.000Z",
        createdAt: "2026-11-03T00:00:00.000Z",
        token: "A".repeat(43),
      };
    },
    list: async (...args) => {
      calls.push(["list", ...args]);
      return { status: "ok", page: { items: [], nextCursor: null } };
    },
    revoke: async (...args) => {
      calls.push(["revoke", ...args]);
      return { status: "revoked" };
    },
    accept: async (...args) => {
      calls.push(["accept", ...args]);
      return { status: "accepted" };
    },
  };
  const app = buildApp({
    pingDatabase: async () => {},
    logLevel: "silent",
    staff,
    invitations,
    trustedProxies: ["192.0.2.8"],
  });
  return { app, staff, invitations, calls };
}

const createdBody = { email: "staff@example.invalid" };
const acceptBody = { token: "A".repeat(43), name: "New Staff", password: "synthetic-password" };

test("invitation routes use the session actor and reject forged identity, origin and extra fields", async () => {
  const { app, calls } = setup();
  try {
    expect((await app.inject(root)).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: root,
          headers: { origin, "x-user-id": "forged" },
          payload: createdBody,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${root}/${invitationId}`,
          headers: { origin },
        })
      ).statusCode,
    ).toBe(204);
    expect(calls.map((call) => call.slice(0, 3))).toEqual([
      ["list", merchantId, "session-user"],
      ["create", merchantId, "session-user"],
      ["revoke", merchantId, "session-user"],
    ]);
    calls.length = 0;
    for (const headers of [{}, { origin: "https://attacker.invalid" }]) {
      expect(
        (await app.inject({ method: "POST", url: root, headers, payload: createdBody })).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/team/invitations/accept",
            headers,
            payload: acceptBody,
          })
        ).statusCode,
      ).toBe(403);
    }
    for (const payload of [
      {},
      { email: "staff@example.invalid", role: "owner" },
      { email: "not-an-email" },
    ])
      expect(
        (await app.inject({ method: "POST", url: root, headers: { origin }, payload })).statusCode,
      ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/team/invitations/accept",
          headers: { origin },
          payload: { ...acceptBody, email: "other@example.invalid" },
        })
      ).statusCode,
    ).toBe(400);
    expect(calls).toEqual([]);
  } finally {
    await app.close();
  }
});

test("invitation acceptance uses the proxy client only for its rate-limit key", async () => {
  const { app, calls } = setup();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/team/invitations/accept",
      remoteAddress: "::ffff:192.0.2.8",
      headers: { origin, "x-forwarded-for": "198.51.100.20, 203.0.113.4" },
      payload: acceptBody,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });
    expect(calls[0]).toEqual(["accept", acceptBody, "invitation-accept:203.0.113.4"]);
    const direct = await app.inject({
      method: "POST",
      url: "/api/team/invitations/accept",
      remoteAddress: "203.0.113.50",
      headers: { origin, "x-forwarded-for": "198.51.100.20" },
      payload: acceptBody,
    });
    expect(direct.statusCode).toBe(200);
    expect(calls[1]?.[2]).toBe("invitation-accept:203.0.113.50");
  } finally {
    await app.close();
  }
});

test("invitation routes hide tokens, addresses and infrastructure details", async () => {
  const { app, invitations, staff } = setup();
  invitations.create = async () => {
    throw new Error("postgres://staff:synthetic-private-token@database.invalid/app");
  };
  invitations.accept = async () => ({ status: "unavailable" });
  staff.auth.api.getSession = async () => null;
  try {
    const unsigned = await app.inject({
      method: "POST",
      url: root,
      headers: { origin },
      payload: createdBody,
    });
    expect(unsigned.statusCode).toBe(401);
    staff.auth.api.getSession = async () => ({ user: { id: "session-user", name: "Owner" } });
    const failed = await app.inject({
      method: "POST",
      url: root,
      headers: { origin },
      payload: createdBody,
    });
    expect(failed.statusCode).toBe(503);
    expect(failed.body).not.toContain("synthetic-private");
    const missing = await app.inject({
      method: "POST",
      url: "/api/team/invitations/accept",
      headers: { origin },
      payload: acceptBody,
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.body).not.toContain(acceptBody.token);
    expect(missing.body).not.toContain(acceptBody.password);
  } finally {
    await app.close();
  }
});
