import { describe, expect, test } from "bun:test";
import { createLoggerOptions } from "@fcom/config";
import Fastify from "fastify";
import { buildApp } from "./app.ts";
import { registerStaffRoutes, type StaffServices } from "./staff-routes.ts";

function services(getSession: StaffServices["auth"]["api"]["getSession"]): StaffServices {
  return {
    origin: "http://localhost:5173",
    auth: {
      handler: async () => Response.json({ token: "must-not-reach-browser" }),
      api: { getSession },
    },
    merchants: { listForUser: async () => [], findForUser: async () => null },
  };
}

describe("staff route boundaries", () => {
  test("registration requires configured email, trusted origin and strictly validated fields", async () => {
    const staff = services(async () => null);
    const app = buildApp({ pingDatabase: async () => {}, logLevel: "silent", staff });
    const forwarded: Request[] = [];
    staff.auth.handler = async (request) => {
      forwarded.push(request);
      return Response.json({ token: "private-token", user: { email: "private@example.invalid" } });
    };
    const body = {
      name: "Synthetic Owner",
      email: "NEW@example.invalid",
      password: "synthetic-password-1234",
    };
    const register = (payload: unknown, origin = staff.origin, url = "/api/auth/register") =>
      app.inject({
        method: "POST",
        url,
        headers: { origin, "content-type": "application/json" },
        payload: JSON.stringify(payload),
      });
    try {
      expect((await app.inject("/api/auth/registration")).json()).toEqual({ available: false });
      expect((await register(body)).statusCode).toBe(503);
      staff.emailDelivery = true;
      expect((await app.inject("/api/auth/registration")).json()).toEqual({ available: true });
      expect((await register(body, "https://attacker.invalid")).statusCode).toBe(403);
      for (const payload of [
        { ...body, emailVerified: true },
        { ...body, merchantId: crypto.randomUUID() },
        { ...body, password: "short" },
        { ...body, name: " " },
      ])
        expect((await register(payload)).statusCode).toBe(400);
      expect((await register(body, staff.origin, "/api/auth/register?role=owner")).statusCode).toBe(
        400,
      );
      expect(forwarded).toHaveLength(0);
      const response = await register(body);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true });
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(forwarded).toHaveLength(1);
      const request = forwarded[0];
      if (!request) throw new Error("Registration not forwarded");
      expect(new URL(request.url).pathname).toBe("/api/auth/sign-up/email");
      expect(await request.json()).toEqual({ ...body, email: "new@example.invalid" });
    } finally {
      await app.close();
    }
  });
  test("password reset stays unavailable until email delivery is configured", async () => {
    const staff = services(async () => null);
    const app = buildApp({ pingDatabase: async () => {}, logLevel: "silent", staff });
    const email = "reset-marker@example.invalid";
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/request-password-reset",
        headers: { origin: staff.origin },
        payload: { email },
      });
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain(email);
      expect(response.json()).toEqual({ error: "Email delivery is not configured" });
    } finally {
      await app.close();
    }
  });

  test("failure logs distinguish connection and schema faults without leaking error values", async () => {
    const lines: string[] = [];
    const secret = "synthetic-private-database-password";
    const connection = Object.assign(new Error(secret), { code: "ECONNREFUSED" });
    const schema = Object.assign(new Error(secret), { code: "42P01", detail: secret });
    const unexpected = Object.assign(new Error(secret), { code: secret });
    const app = Fastify({
      logger: {
        ...createLoggerOptions("error"),
        stream: {
          write: (line: string) => {
            lines.push(line);
          },
        },
      },
    });
    const staff = services(async () => {
      throw new Error(secret, { cause: schema });
    });
    staff.auth.handler = async () => {
      throw new Error(secret, { cause: connection });
    };
    registerStaffRoutes(app, staff);
    try {
      const auth = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: staff.origin },
        payload: {},
      });
      const session = await app.inject("/api/session");
      staff.auth.api.getSession = async () => ({ user: { id: "real-user", name: "Staff" } });
      staff.merchants.findForUser = async () => {
        throw unexpected;
      };
      const merchant = await app.inject("/api/merchants/01e5c099-06ae-44e0-a13e-61ade02eed03");
      for (const response of [auth, session, merchant]) {
        expect(response.statusCode).toBe(503);
        expect(response.body).not.toContain(secret);
      }
      const entries: unknown[] = lines.map((line) => JSON.parse(line));
      expect(entries).toEqual([
        expect.objectContaining({
          reqId: expect.any(String),
          operation: "sign-in/email",
          failureCategory: "database_connection",
          failureCode: "ECONNREFUSED",
        }),
        expect.objectContaining({
          reqId: expect.any(String),
          operation: "staff-session",
          failureCategory: "database_schema",
          failureCode: "42P01",
        }),
        expect.objectContaining({
          reqId: expect.any(String),
          operation: "merchant-access",
          failureCategory: "unexpected_error",
        }),
      ]);
      expect(lines.join("")).not.toContain(secret);
    } finally {
      await app.close();
    }
  });

  test("unauthenticated requests do not reach membership lookups", async () => {
    const staff = services(async () => null);
    let queried = false;
    staff.merchants.findForUser = async () => {
      queried = true;
      throw new Error("must not run");
    };
    const app = buildApp({ pingDatabase: async () => {}, logLevel: "silent", staff });
    try {
      const response = await app.inject("/api/merchants/01e5c099-06ae-44e0-a13e-61ade02eed03");
      expect(response.statusCode).toBe(401);
      expect(queried).toBe(false);
    } finally {
      await app.close();
    }
  });

  test("session and database faults fail closed without exposing details", async () => {
    const app = buildApp({
      pingDatabase: async () => {},
      logLevel: "silent",
      staff: services(async () => {
        throw new Error("postgresql://user:secret@database/fcom");
      }),
    });
    try {
      for (const path of ["/api/session", "/api/merchants/01e5c099-06ae-44e0-a13e-61ade02eed03"]) {
        const response = await app.inject(path);
        expect(response.statusCode).toBe(503);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.body).not.toContain("secret");
      }
    } finally {
      await app.close();
    }
  });

  test("authorization uses the authenticated user, not caller-supplied identity", async () => {
    const staff = services(async () => ({ user: { id: "real-user", name: "Staff" } }));
    const calls: string[][] = [];
    staff.merchants.findForUser = async (userId, merchantId) => {
      calls.push([userId, merchantId]);
      return null;
    };
    const app = buildApp({ pingDatabase: async () => {}, logLevel: "silent", staff });
    const merchantId = "01e5c099-06ae-44e0-a13e-61ade02eed03";
    try {
      const response = await app.inject({
        url: `/api/merchants/${merchantId}?userId=forged-user`,
        headers: { "x-user-id": "forged-user", "x-merchant-id": "forged-merchant" },
      });
      expect(response.statusCode).toBe(404);
      expect(calls).toEqual([["real-user", merchantId]]);
    } finally {
      await app.close();
    }
  });

  test("authentication strips response tokens and overwrites spoofed IP headers", async () => {
    const staff = services(async () => null);
    const clientIps: (string | null)[] = [];
    staff.auth.handler = async (request) => {
      clientIps.push(request.headers.get("x-fcom-client-ip"));
      const headers = new Headers();
      headers.append("set-cookie", "session=synthetic; HttpOnly");
      headers.append("set-cookie", "other=synthetic; HttpOnly");
      return Response.json({ token: "must-not-reach-browser" }, { headers });
    };
    const app = buildApp({ pingDatabase: async () => {}, logLevel: "silent", staff });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress: "192.0.2.5",
        headers: { origin: staff.origin, "x-fcom-client-ip": "203.0.113.10" },
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true });
      expect(response.cookies).toHaveLength(2);
      expect(clientIps).toEqual(["192.0.2.5"]);
    } finally {
      await app.close();
    }
  });

  test("only a configured proxy can supply the sign-in client address", async () => {
    const staff = services(async () => null);
    const clientIps: (string | null)[] = [];
    staff.auth.handler = async (request) => {
      clientIps.push(request.headers.get("x-fcom-client-ip"));
      return Response.json({ ok: true });
    };
    const app = buildApp({
      pingDatabase: async () => {},
      logLevel: "silent",
      staff,
      trustedProxies: ["192.0.2.8", "192.0.2.9"],
    });
    try {
      const proxied = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress: "::ffff:192.0.2.8",
        headers: {
          origin: staff.origin,
          "x-forwarded-for": "198.51.100.10, 192.0.2.9",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
        },
        payload: {},
      });
      const direct = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress: "203.0.113.50",
        headers: { origin: staff.origin, "x-forwarded-for": "198.51.100.10" },
        payload: {},
      });
      expect(proxied.statusCode).toBe(200);
      expect(direct.statusCode).toBe(200);
      expect(clientIps).toEqual(["198.51.100.10", "203.0.113.50"]);
    } finally {
      await app.close();
    }
  });
});
