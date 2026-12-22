import { describe, expect, test } from "bun:test";
import { readAuthEmailConfiguration, readAuthEmailOutbox, readAuthEnvironment } from "./index.ts";

describe("authentication configuration", () => {
  test("Resend needs a server key and sender, mutually exclusive with the private outbox", () => {
    const resend = {
      RESEND_API_KEY: "re_synthetic-secret-marker",
      AUTH_EMAIL_FROM: "accounts@example.invalid",
    };
    expect(readAuthEmailConfiguration({})).toBeNull();
    expect(readAuthEmailConfiguration({ AUTH_EMAIL_OUTBOX: "outbox" })).toEqual({ kind: "outbox" });
    expect(readAuthEmailConfiguration(resend)).toEqual({ kind: "resend", ...resend });
    for (const invalid of [
      { ...resend, RESEND_API_KEY: "" },
      { ...resend, RESEND_API_KEY: "re_secret-marker\r\nX-Injected: value" },
      { ...resend, RESEND_API_KEY: "secret-marker" },
      { ...resend, AUTH_EMAIL_FROM: "accounts@example.invalid\r\nBcc: victim@example.invalid" },
      { RESEND_API_KEY: "re_secret-marker" },
      { AUTH_EMAIL_FROM: "accounts@example.invalid" },
      { ...resend, AUTH_EMAIL_OUTBOX: "outbox" },
      { ...resend, AUTH_SMTP_PASSWORD: "secret-marker" },
      { AUTH_SMTP_HOST: "smtp.example.invalid" },
    ]) {
      expect(() => readAuthEmailConfiguration(invalid)).toThrow();
      try {
        readAuthEmailConfiguration(invalid);
      } catch (error) {
        expect(error instanceof Error ? error.message : "").not.toContain("secret-marker");
      }
    }
  });
  const secret = "synthetic-test-secret-with-at-least-32-characters";
  test("requires an explicit secret and an exact secure origin", () => {
    for (const origin of ["https://inbox.example.com", "http://localhost:5173"]) {
      expect(readAuthEnvironment({ AUTH_SECRET: secret, APP_ORIGIN: origin }).APP_ORIGIN).toBe(
        origin,
      );
    }
    for (const origin of [
      "http://inbox.example.com",
      "https://inbox.example.com/path",
      "https://inbox.example.com/",
      "https://user:pass@inbox.example.com",
    ]) {
      expect(() => readAuthEnvironment({ AUTH_SECRET: secret, APP_ORIGIN: origin })).toThrow(
        "APP_ORIGIN",
      );
    }
    expect(() => readAuthEnvironment({ APP_ORIGIN: "http://localhost:5173" })).toThrow(
      "AUTH_SECRET",
    );
  });

  test("validation errors exclude configuration values", () => {
    expect(() =>
      readAuthEnvironment({
        AUTH_SECRET: "secret-value",
        APP_ORIGIN: "https://user:password@example.com",
      }),
    ).toThrow("Invalid authentication configuration: AUTH_SECRET, APP_ORIGIN. See .env.example.");
  });

  test("email delivery is off unless the outbox mode is explicit", () => {
    expect(readAuthEmailOutbox({})).toBe(false);
    expect(readAuthEmailOutbox({ AUTH_EMAIL_OUTBOX: "outbox" })).toBe(true);
    const marker = "smtp://user:secret-marker@mail.example";
    expect(() => readAuthEmailOutbox({ AUTH_EMAIL_OUTBOX: marker })).toThrow(
      "Invalid configuration: AUTH_EMAIL_OUTBOX. See .env.example.",
    );
    try {
      readAuthEmailOutbox({ AUTH_EMAIL_OUTBOX: marker });
    } catch (error) {
      expect(error instanceof Error ? error.message : "").not.toContain("secret-marker");
    }
  });
});
