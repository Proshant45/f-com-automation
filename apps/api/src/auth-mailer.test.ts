import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AuthMail,
  accountLink,
  authEmailFailureDiagnostics,
  createOutboxMailer,
  createResendMailer,
} from "./auth-mailer.ts";

const config = {
  kind: "resend" as const,
  RESEND_API_KEY: "re_synthetic-private-key-marker",
  AUTH_EMAIL_FROM: "accounts@example.invalid",
};
const message: AuthMail = {
  to: "synthetic-recipient@example.invalid",
  purpose: "verify",
  url: accountLink("https://inbox.example.invalid", "verify", "synthetic-private-token-marker"),
};
const receipt = () => Response.json({ id: "opaque-synthetic-email-id" });

test("Resend sends account mail using server credentials, a fixed HTTPS endpoint and a safe receipt", async () => {
  const requests: Request[] = [];
  const mailer = createResendMailer(config, async (url, options) => {
    requests.push(new Request(url, options));
    expect(options.redirect).toBe("error");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return receipt();
  });
  await mailer.send(message);
  const request = requests[0];
  if (!request) throw new Error("Request missing");
  expect(request.url).toBe("https://api.resend.com/emails");
  expect(request.method).toBe("POST");
  expect(request.headers.get("authorization")).toBe(`Bearer ${config.RESEND_API_KEY}`);
  expect(request.headers.get("content-type")).toBe("application/json");
  expect(await request.json()).toEqual({
    from: config.AUTH_EMAIL_FROM,
    to: [message.to],
    subject: "Verify your email — Fcom",
    text: `Verify your email\n\n${message.url}\n\nThis link expires in one hour. If you did not request it, ignore this email.`,
  });
  expect(request.url).not.toContain(config.RESEND_API_KEY);
  expect(request.headers.get("idempotency-key")).toMatch(/^auth-email\/[a-f0-9]{64}$/);
});

test("exact mail replays share a private idempotency key across mailer instances", async () => {
  const keys: (string | null)[] = [];
  const request = async (_url: string, options: RequestInit) => {
    keys.push(new Headers(options.headers).get("idempotency-key"));
    return receipt();
  };
  await createResendMailer(config, request).send(message);
  await createResendMailer(config, request).send(message);
  await createResendMailer(config, request).send({ ...message, url: `${message.url}-new` });
  await createResendMailer(config, request).send({ ...message, purpose: "reset" });
  await createResendMailer(config, request).send({ ...message, to: "other@example.invalid" });
  await createResendMailer(
    { ...config, AUTH_EMAIL_FROM: "other-sender@example.invalid" },
    request,
  ).send(message);
  expect(keys[0]).toBe(keys[1]);
  expect(new Set(keys).size).toBe(5);
  expect(keys.join(" ")).not.toContain("synthetic");
});

test.each([401, 403, 422, 429, 500, 503])(
  "Resend HTTP %s is sanitized without retries or raw body reads",
  async (status) => {
    let calls = 0,
      reads = 0,
      cancelled = false;
    const mailer = createResendMailer(config, async () => {
      calls++;
      return new Response(
        new ReadableStream(
          {
            pull() {
              reads++;
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        ),
        { status },
      );
    });
    let failure: unknown;
    try {
      await mailer.send(message);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(authEmailFailureDiagnostics(failure)).toEqual({
      failureCategory: "email_delivery",
      failureCode: status >= 500 || status === 429 ? "provider_unavailable" : "provider_rejected",
      providerStatus: status,
    });
    expect(calls).toBe(1);
    expect(reads).toBe(0);
    expect(cancelled).toBe(true);
  },
);

test.each([
  "not-json-private-marker",
  JSON.stringify({ error: "private-marker" }),
  JSON.stringify({ id: 7 }),
  JSON.stringify({ id: "" }),
  "x".repeat(8193),
])("Resend rejects malformed or oversized receipts: %#", async (body) => {
  const mailer = createResendMailer(config, async () => new Response(body));
  let failure: unknown;
  try {
    await mailer.send(message);
  } catch (error) {
    failure = error;
  }
  expect(authEmailFailureDiagnostics(failure)).toEqual({
    failureCategory: "email_delivery",
    failureCode: "invalid_response",
  });
  expect(failure instanceof Error ? failure.message : "").not.toContain("private-marker");
});

test("Resend network faults omit raw error messages, causes and arbitrary codes", async () => {
  let calls = 0;
  const mailer = createResendMailer(config, async () => {
    calls++;
    throw Object.assign(new Error(`${config.RESEND_API_KEY} ${message.url}`), {
      code: "private-code",
    });
  });
  let failure: unknown;
  try {
    await mailer.send(message);
  } catch (error) {
    failure = error;
  }
  expect(calls).toBe(1);
  expect(authEmailFailureDiagnostics(failure)).toEqual({
    failureCategory: "email_delivery",
    failureCode: "provider_unavailable",
  });
  expect(failure).toBeInstanceOf(Error);
  if (!(failure instanceof Error)) throw new Error("Expected delivery failure");
  expect(failure.message).not.toContain("private");
  expect(failure.cause).toBeUndefined();
  expect(authEmailFailureDiagnostics(new Error("private error"))).toEqual({
    failureCategory: "email_delivery",
  });
});

test("Resend bounds the request and body read with one timeout signal", async () => {
  let calls = 0;
  const mailer = createResendMailer(config, async (_url, options) => {
    calls++;
    const signal = options.signal;
    if (!signal) throw new Error("Missing cancellation signal");
    return new Response(
      new ReadableStream({
        start(controller) {
          signal.addEventListener(
            "abort",
            () => controller.error(new Error("private provider error")),
            { once: true },
          );
        },
      }),
    );
  });
  let failure: unknown;
  try {
    await mailer.send(message);
  } catch (error) {
    failure = error;
  }
  expect(calls).toBe(1);
  expect(authEmailFailureDiagnostics(failure)).toEqual({
    failureCategory: "email_delivery",
    failureCode: "delivery_timeout",
  });
}, 10000);

test("local auth outbox keeps account links in private files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fcom-email-"));
  try {
    await createOutboxMailer(directory).send(message);
    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    const file = files[0];
    if (!file) throw new Error("Outbox message missing");
    expect(JSON.parse(await readFile(join(directory, file), "utf8"))).toEqual(message);
    expect((await stat(join(directory, file))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
