import { describe, expect, test } from "bun:test";
import pino from "pino";
import { createLoggerOptions } from "./logging.ts";

function captureLogs() {
  const lines: string[] = [];
  const logger = pino(createLoggerOptions("info"), {
    write: (line: string) => {
      lines.push(line);
    },
  });
  return { logger, output: () => lines.join("") };
}

describe("shared logger options", () => {
  test("redacts credentials in request headers and structured fields", () => {
    const { logger, output } = captureLogs();
    logger.info(
      {
        req: { headers: { authorization: "Bearer synthetic-token", cookie: "sid=synthetic" } },
        res: { headers: { "set-cookie": "sid=synthetic-response-cookie" } },
        apiKey: "synthetic-api-key",
        META_API_KEY: "synthetic-meta-model-key",
        RESEND_API_KEY: "re_synthetic-resend-key",
        mail: {
          RESEND_API_KEY: "re_synthetic-nested-resend-key",
          AUTH_EMAIL_FROM: "sender@example.invalid",
        },
        provider: { MODEL_API_KEY: "synthetic-model-api-key" },
        appSecret: "synthetic-meta-secret",
        verifyToken: "synthetic-meta-verify",
        pageAccessToken: "synthetic-page-token",
        messageText: "synthetic-message-text",
        text: "synthetic-outgoing-text",
        proposal: { text: "synthetic-private-proposal" },
        providerToken: { access_token: "synthetic-snake-token" },
        customerId: "synthetic-customer-id",
        authSecret: "synthetic-auth-secret",
        sessionToken: "synthetic-session-token",
        identity: { idToken: "synthetic-id-token" },
        connector: { accessToken: "synthetic-access-token" },
        customer: { phone: "+8801700000000", name: "Synthetic Customer" },
      },
      "request",
    );

    const text = output();
    for (const secret of [
      "synthetic-token",
      "sid=synthetic",
      "synthetic-api-key",
      "synthetic-meta-model-key",
      "re_synthetic-resend-key",
      "re_synthetic-nested-resend-key",
      "sender@example.invalid",
      "synthetic-model-api-key",
      "synthetic-meta-secret",
      "synthetic-meta-verify",
      "synthetic-page-token",
      "synthetic-message-text",
      "synthetic-outgoing-text",
      "synthetic-private-proposal",
      "synthetic-snake-token",
      "synthetic-customer-id",
      "synthetic-response-cookie",
      "synthetic-auth-secret",
      "synthetic-session-token",
      "synthetic-id-token",
      "synthetic-access-token",
      "+8801700000000",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("[Redacted]");
    expect(text).toContain("Synthetic Customer");
  });

  test("keeps correlation identifiers bound to child loggers", () => {
    const { logger, output } = captureLogs();
    logger.child({ jobId: "job-1" }).info({ probeId: "probe-1" }, "processed");

    const entry: unknown = JSON.parse(output());
    expect(entry).toMatchObject({ jobId: "job-1", probeId: "probe-1", msg: "processed" });
  });
});
