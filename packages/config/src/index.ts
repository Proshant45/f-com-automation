import { z } from "zod";
import { logLevelSchema } from "./logging.ts";
import { parseTrustedProxies } from "./proxy.ts";

export { errorDiagnostics } from "./error-diagnostics.ts";
export { createLoggerOptions, type LogLevel, redactedLogPaths } from "./logging.ts";
export {
  type MessengerTestScope,
  messengerTestConfigSchema,
  messengerTestIncludes,
  messengerTestScopeSchema,
  readMessengerTestConfiguration,
} from "./messenger-test.ts";
export { clientAddress, parseTrustedProxies } from "./proxy.ts";

const databaseUrl = z.url().refine((value) => /^postgres(ql)?:\/\//.test(value), {
  message: "DATABASE_URL must use postgres:// or postgresql://",
});

const serverEnvironment = z.object({
  DATABASE_URL: databaseUrl,
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: logLevelSchema.default("info"),
});

export function readEnvironment(source: Record<string, string | undefined> = process.env) {
  const result = serverEnvironment.safeParse(source);
  if (!result.success) {
    // Do not include configuration values: they may contain passwords or API keys.
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Invalid configuration: ${fields.join(", ")}. See .env.example.`);
  }
  return { ...result.data, trustedProxies: parseTrustedProxies(source.TRUSTED_PROXIES) };
}

const authEnvironment = z.object({
  AUTH_SECRET: z.string().min(32),
  APP_ORIGIN: z.url().refine((value) => {
    const url = new URL(value);
    return (
      url.origin === value &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    );
  }),
});

export function readAuthEnvironment(source: Record<string, string | undefined> = process.env) {
  const result = authEnvironment.safeParse(source);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(
      `Invalid authentication configuration: ${fields.join(", ")}. See .env.example.`,
    );
  }
  return result.data;
}

/** `outbox` stores messages as private files. Any other value is a startup failure. */
export function readAuthEmailOutbox(source: Record<string, string | undefined> = process.env) {
  const value = source.AUTH_EMAIL_OUTBOX;
  if (value === undefined || value.trim() === "") return false;
  if (value === "outbox") return true;
  throw new Error("Invalid configuration: AUTH_EMAIL_OUTBOX. See .env.example.");
}

const resendEnvironment = z.object({
  RESEND_API_KEY: z
    .string()
    .regex(/^re_[A-Za-z0-9_-]+$/)
    .max(512),
  AUTH_EMAIL_FROM: z.email().max(254),
});

export function readAuthEmailConfiguration(
  source: Record<string, string | undefined> = process.env,
) {
  const outbox = readAuthEmailOutbox(source);
  if (Object.entries(source).some(([key, value]) => key.startsWith("AUTH_SMTP_") && !!value))
    throw new Error("SMTP configuration is no longer supported. Use Resend. See .env.example.");
  const configured = Object.keys(resendEnvironment.shape).some((key) => !!source[key]);
  if (outbox && configured) throw new Error("Choose either Resend or the local auth outbox.");
  if (outbox) return { kind: "outbox" as const };
  if (!configured) return null;
  const result = resendEnvironment.safeParse(source);
  if (!result.success) throw new Error("Invalid auth Resend configuration. See .env.example.");
  return { kind: "resend" as const, ...result.data };
}

const messengerEnvironment = z.object({
  META_APP_ID: z.string().regex(/^\d+$/),
  META_APP_SECRET: z.string().min(16),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(32),
});
export function readMessengerEnvironment(source: Record<string, string | undefined> = process.env) {
  if (!["META_APP_ID", "META_APP_SECRET", "META_WEBHOOK_VERIFY_TOKEN"].some((key) => source[key]))
    return null;
  const result = messengerEnvironment.safeParse(source);
  if (!result.success)
    throw new Error(
      "Invalid Messenger configuration. Set META_APP_ID, META_APP_SECRET and META_WEBHOOK_VERIFY_TOKEN. See .env.example.",
    );
  return result.data;
}

const pageEnvironment = z.object({
  META_PAGE_ID: z.string().regex(/^\d+$/),
  META_PAGE_ACCESS_TOKEN: z.string().min(1),
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.0$/),
});
export function readPageEnvironment(source: Record<string, string | undefined> = process.env) {
  const messenger = readMessengerEnvironment(source);
  const result = pageEnvironment.safeParse(source);
  if (!messenger || !result.success)
    throw new Error(
      "Invalid Page configuration. Configure Messenger plus META_PAGE_ID, META_PAGE_ACCESS_TOKEN and META_GRAPH_VERSION. See .env.example.",
    );
  return { ...messenger, ...result.data };
}
