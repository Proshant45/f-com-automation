import { z } from "zod";

export const logLevelSchema = z.enum([
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
]);
export type LogLevel = z.infer<typeof logLevelSchema>;

/**
 * Structured log fields that may carry credentials or customer contact data.
 * Pino removes them before serialization. A `*` matches exactly one level, so
 * log such values under these keys at the top level or one object deep. Redaction
 * cannot clean secrets interpolated into message strings or error messages.
 */
const sensitiveFields = [
  "password",
  "token",
  "accessToken",
  "refreshToken",
  "apiKey",
  "secret",
  "databaseUrl",
  "phone",
  "email",
  "idToken",
  "sessionToken",
  "authSecret",
  "AUTH_SECRET",
  "AUTH_SMTP_USER",
  "AUTH_SMTP_PASSWORD",
  "RESEND_API_KEY",
  "AUTH_EMAIL_FROM",
  "META_API_KEY",
  "MODEL_API_KEY",
  "META_APP_SECRET",
  "META_WEBHOOK_VERIFY_TOKEN",
  "META_PAGE_ACCESS_TOKEN",
  "appSecret",
  "verifyToken",
  "pageAccessToken",
  "messageText",
  "customerId",
  "text",
  "proposal",
  "page_access_token",
  "access_token",
] as const;

export const redactedLogPaths: readonly string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  ...sensitiveFields.flatMap((field) => [field, `*.${field}`]),
];

/** Pino options shared by the Fastify API logger and the worker logger. */
export function createLoggerOptions(level: LogLevel) {
  return {
    level,
    redact: { paths: [...redactedLogPaths], censor: "[Redacted]" },
  };
}
