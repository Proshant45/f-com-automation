import { expect, test } from "bun:test";
import { buildApp } from "./app.ts";
import type { StaffServices } from "./staff-routes.ts";
import type { createTeamAdministration } from "./team.ts";

const merchantId = "01e5c099-06ae-44e0-a13e-61ade02eed03";
const root = `/api/merchants/${merchantId}/team`;
const origin = "http://localhost:5173";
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
  const team: ReturnType<typeof createTeamAdministration> = {
    list: async (...args) => {
      calls.push(args);
      return { status: "ok", page: { items: [], nextCursor: null } };
    },
    removeStaff: async (...args) => {
      calls.push(args);
      return { status: "removed" };
    },
  };
  const app = buildApp({ pingDatabase: async () => {}, logLevel: "silent", staff, team });
  return { app, staff, team, calls };
}

test("team routes derive actor from session and validate cursor, parameters, origin and input", async () => {
  const { app, calls } = setup();
  try {
    expect(
      (await app.inject({ url: `${root}?cursor=member-50`, headers: { "x-user-id": "forged" } }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${root}/target-user`,
          headers: { origin, "x-user-id": "forged" },
        })
      ).statusCode,
    ).toBe(204);
    expect(calls).toEqual([
      [merchantId, "session-user", "member-50"],
      [merchantId, "session-user", "target-user"],
    ]);
    calls.length = 0;
    for (const url of [`${root}?userId=forged`, `${root}?cursor=`, "/api/merchants/invalid/team"])
      expect((await app.inject(url)).statusCode).toBe(400);
    for (const headers of [{}, { origin: "https://attacker.invalid" }])
      expect(
        (await app.inject({ method: "DELETE", url: `${root}/target-user`, headers })).statusCode,
      ).toBe(403);
    for (const request of [
      { url: `${root}/target-user?actorId=forged` },
      { url: `${root}/target-user`, payload: { actorId: "forged" } },
      { url: "/api/merchants/invalid/team/target-user" },
    ])
      expect(
        (await app.inject({ method: "DELETE", headers: { origin }, ...request })).statusCode,
      ).toBe(400);
    expect(calls).toEqual([]);
  } finally {
    await app.close();
  }
});

test("team administration does not access membership services without a session", async () => {
  const { app, staff, calls } = setup();
  staff.auth.api.getSession = async () => null;
  try {
    for (const request of [
      { url: root },
      { method: "DELETE" as const, url: `${root}/target`, headers: { origin } },
    ]) {
      const response = await app.inject(request);
      expect(response.statusCode).toBe(401);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect(calls).toEqual([]);
  } finally {
    await app.close();
  }
});

test("team routes distinguish protected owners, unavailable scope and infrastructure faults", async () => {
  const { app, team } = setup();
  const remove = () => app.inject({ method: "DELETE", url: `${root}/target`, headers: { origin } });
  try {
    team.removeStaff = async () => ({ status: "owner_protected" });
    expect((await remove()).statusCode).toBe(409);
    team.list = async () => ({ status: "unavailable" });
    team.removeStaff = async () => ({ status: "unavailable" });
    expect((await app.inject(root)).statusCode).toBe(404);
    expect((await remove()).statusCode).toBe(404);
    const fail = async (): Promise<never> => {
      throw new Error("synthetic-private-connection-string");
    };
    team.list = fail;
    team.removeStaff = fail;
    for (const response of [await app.inject(root), await remove()]) {
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain("synthetic-private");
    }
  } finally {
    await app.close();
  }
});
