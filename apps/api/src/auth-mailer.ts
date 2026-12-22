import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { readAuthEmailConfiguration } from "@fcom/config";
import { z } from "zod";

export type AuthMail = {
  to: string;
  purpose: "reset" | "verify";
  url: string;
};

export type AuthMailer = {
  send(message: AuthMail): Promise<void>;
};

class AuthEmailDeliveryError extends Error {
  constructor(
    readonly reason:
      | "provider_rejected"
      | "provider_unavailable"
      | "invalid_response"
      | "delivery_timeout",
    readonly providerStatus?: number,
  ) {
    super(`Auth email delivery failed: ${reason}`);
  }
}

/** Provider errors can contain recipients, links and credentials; expose only our codes. */
export function authEmailFailureDiagnostics(error: unknown) {
  return {
    failureCategory: "email_delivery",
    ...(error instanceof AuthEmailDeliveryError
      ? {
          failureCode: error.reason,
          ...(error.providerStatus === undefined ? {} : { providerStatus: error.providerStatus }),
        }
      : {}),
  };
}

const resendReceiptSchema = z.object({ id: z.string().min(1).max(200) });

async function readResendReceipt(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new AuthEmailDeliveryError("invalid_response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 8192) {
        await reader.cancel().catch(() => {});
        throw new AuthEmailDeliveryError("invalid_response");
      }
      chunks.push(chunk.value);
    }
    let value: unknown;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new AuthEmailDeliveryError("invalid_response");
    }
    if (!resendReceiptSchema.safeParse(value).success)
      throw new AuthEmailDeliveryError("invalid_response");
  } finally {
    reader.releaseLock();
  }
}

export function createResendMailer(
  config: Extract<ReturnType<typeof readAuthEmailConfiguration>, { kind: "resend" }>,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
): AuthMailer {
  return {
    async send(message) {
      const action = message.purpose === "reset" ? "Reset your password" : "Verify your email";
      const body = JSON.stringify({
        from: config.AUTH_EMAIL_FROM,
        to: [message.to],
        subject: `${action} — Fcom`,
        text: `${action}\n\n${message.url}\n\nThis link expires in one hour. If you did not request it, ignore this email.`,
      });
      // Stable for the exact mail, without putting addresses or account tokens in
      // provider headers. Resend deduplicates identical keys for 24 hours.
      const idempotencyKey = `auth-email/${createHash("sha256").update(body).digest("hex")}`;
      const signal = AbortSignal.timeout(8000);
      try {
        const response = await request("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            authorization: `Bearer ${config.RESEND_API_KEY}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body,
          signal,
          redirect: "error",
        });
        if (!response.ok) {
          // Do not parse/log provider error bodies, which may echo sensitive data.
          await response.body?.cancel().catch(() => {});
          throw new AuthEmailDeliveryError(
            response.status === 429 || response.status >= 500
              ? "provider_unavailable"
              : "provider_rejected",
            response.status,
          );
        }
        await readResendReceipt(response);
      } catch (error) {
        if (error instanceof AuthEmailDeliveryError) throw error;
        // Never preserve a raw fetch error as a cause: it can contain the request.
        throw new AuthEmailDeliveryError(
          signal.aborted ? "delivery_timeout" : "provider_unavailable",
        );
      }
      // No automatic retries; acceptance is distinct from delivery to an inbox.
    },
  };
}

const outboxDirectory = fileURLToPath(new URL("../../../.local/auth-email/", import.meta.url));

/** Local development only. Each message is a private file, not an application log. */
export function createOutboxMailer(directory = outboxDirectory): AuthMailer {
  return {
    async send(message) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(
        join(directory, `${Date.now()}-${crypto.randomUUID()}.json`),
        JSON.stringify(message),
        {
          mode: 0o600,
        },
      );
    },
  };
}

export function accountLink(origin: string, purpose: AuthMail["purpose"], token: string) {
  const path = purpose === "reset" ? "reset" : "verify";
  return `${origin}/#${path}=${encodeURIComponent(token)}`;
}
