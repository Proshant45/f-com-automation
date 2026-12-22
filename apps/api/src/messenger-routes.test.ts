import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createLoggerOptions } from "@fcom/config";
import Fastify from "fastify";
import { buildApp } from "./app.ts";
import { registerMessengerRoutes } from "./messenger-routes.ts";

const config = {
  META_APP_ID: "456",
  META_APP_SECRET: "synthetic-app-secret",
  META_WEBHOOK_VERIFY_TOKEN: "synthetic-verification-token-not-for-logs",
};
const payload = JSON.stringify({
  object: "page",
  entry: [
    {
      id: "123",
      messaging: [
        {
          sender: { id: "customer" },
          recipient: { id: "123" },
          timestamp: 1700000000000,
          message: { mid: "m-one", text: "synthetic-private-message" },
        },
      ],
    },
  ],
});
const signed = {
  "content-type": "application/json",
  "x-hub-signature-256": `sha256=${createHmac("sha256", config.META_APP_SECRET).update(payload).digest("hex")}`,
};
test("webhooks reject unsigned input, await durability, and signal storage failure for retry", async () => {
  let received = 0;
  let fail = false;
  const app = buildApp({
    pingDatabase: async () => {},
    logLevel: "silent",
    messenger: {
      config,
      receive: async (messages) => {
        if (fail) throw new Error("private-database-details");
        received += messages.length;
      },
    },
  });
  try {
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/webhooks/messenger",
          payload,
          headers: { "content-type": "application/json" },
        })
      ).statusCode,
    ).toBe(401);
    expect(received).toBe(0);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/webhooks/messenger",
          payload,
          headers: signed,
        })
      ).statusCode,
    ).toBe(200);
    expect(received).toBe(1);
    fail = true;
    const response = await app.inject({
      method: "POST",
      url: "/api/webhooks/messenger",
      payload,
      headers: signed,
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("private-database");
    const invalid = "{";
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/webhooks/messenger",
          payload: invalid,
          headers: {
            ...signed,
            "x-hub-signature-256": `sha256=${createHmac("sha256", config.META_APP_SECRET).update(invalid).digest("hex")}`,
          },
        })
      ).statusCode,
    ).toBe(400);
  } finally {
    await app.close();
  }
});

test("verification challenge and message text never enter request logs", async () => {
  const lines: string[] = [];
  const app = Fastify({
    logger: {
      ...createLoggerOptions("info"),
      stream: {
        write: (line: string) => {
          lines.push(line);
        },
      },
    },
  });
  await registerMessengerRoutes(app, { config, receive: async () => {} });
  try {
    const query = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": config.META_WEBHOOK_VERIFY_TOKEN,
      "hub.challenge": "123456",
    });
    const challenge = await app.inject(`/api/webhooks/messenger?${query}`);
    expect(challenge.statusCode).toBe(200);
    expect(challenge.body).toBe("123456");
    query.set("hub.verify_token", "wrong");
    expect((await app.inject(`/api/webhooks/messenger?${query}`)).statusCode).toBe(403);
    await app.inject({ method: "POST", url: "/api/webhooks/messenger", payload, headers: signed });
    expect(lines.join("")).not.toContain(config.META_WEBHOOK_VERIFY_TOKEN);
    expect(lines.join("")).not.toContain("synthetic-private-message");
  } finally {
    await app.close();
  }
});

test("acknowledgement waits for the storage commit; oversized bodies are rejected", async () => {
  const started = Promise.withResolvers<void>();
  const commit = Promise.withResolvers<void>();
  const app = buildApp({
    pingDatabase: async () => {},
    logLevel: "silent",
    messenger: {
      config,
      receive: async () => {
        started.resolve();
        await commit.promise;
      },
    },
  });
  let acknowledged = false;
  try {
    const pending = app
      .inject({ method: "POST", url: "/api/webhooks/messenger", payload, headers: signed })
      .then((response) => {
        acknowledged = true;
        return response;
      });
    await started.promise;
    expect(acknowledged).toBe(false);
    commit.resolve();
    expect((await pending).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/webhooks/messenger",
          payload: "a".repeat(1024 * 1024 + 1),
          headers: signed,
        })
      ).statusCode,
    ).toBe(413);
  } finally {
    commit.resolve();
    await app.close();
  }
});
