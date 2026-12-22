import { describe, expect, test } from "bun:test";
import { buildApp } from "./app.ts";

describe("health endpoints", () => {
  test("readiness fails without exposing database credentials, while liveness stays available", async () => {
    const app = buildApp({
      logLevel: "silent",
      pingDatabase: async () => {
        throw new Error("postgresql://user:secret@database/fcom");
      },
    });
    try {
      const live = await app.inject("/health/live");
      const ready = await app.inject("/health/ready");
      expect(live.statusCode).toBe(200);
      expect(ready.statusCode).toBe(503);
      expect(ready.json()).toEqual({
        status: "unavailable",
        service: "api",
        database: "unavailable",
      });
      expect(ready.body).not.toContain("secret");
    } finally {
      await app.close();
    }
  });

  test("reports readiness only after the database responds", async () => {
    const app = buildApp({ logLevel: "silent", pingDatabase: async () => {} });
    try {
      const response = await app.inject("/health/ready");
      expect(response.statusCode).toBe(200);
      expect(response.json().database).toBe("connected");
    } finally {
      await app.close();
    }
  });
});
