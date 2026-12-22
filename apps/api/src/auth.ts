import type { readAuthEnvironment } from "@fcom/config";
import type { createDatabase } from "@fcom/db";
import * as schema from "@fcom/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { type AuthMailer, accountLink } from "./auth-mailer.ts";

async function deliver(
  mailer: AuthMailer,
  message: Parameters<AuthMailer["send"]>[0],
  onFailure?: (error: unknown) => void,
) {
  try {
    await mailer.send(message);
  } catch (error) {
    // A delivery failure must not become a different HTTP result from an
    // unknown address. The caller records the failure without the message.
    onFailure?.(error);
  }
}

export function createAuth(
  db: ReturnType<typeof createDatabase>["db"],
  config: ReturnType<typeof readAuthEnvironment>,
  mailer?: AuthMailer,
  onDeliveryFailure?: (error: unknown) => void,
) {
  return betterAuth({
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    secret: config.AUTH_SECRET,
    baseURL: config.APP_ORIGIN,
    trustedOrigins: [config.APP_ORIGIN],
    emailAndPassword: {
      enabled: true,
      // Only our validated registration route exposes signup; the generic auth
      // endpoint stays unmounted. Accounts receive no merchant access here.
      disableSignUp: mailer === undefined,
      autoSignIn: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 60 * 60,
      // Recovery invalidates stolen cookies as well as the old password. Better
      // Auth consumes the token, revokes sessions and writes the hash atomically.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: mailer
        ? async ({ user, token }) => {
            await deliver(
              mailer,
              {
                to: user.email,
                purpose: "reset",
                url: accountLink(config.APP_ORIGIN, "reset", token),
              },
              onDeliveryFailure,
            );
          }
        : undefined,
    },
    emailVerification: {
      sendOnSignUp: mailer !== undefined,
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60,
      sendVerificationEmail: mailer
        ? async ({ user, token }) => {
            await deliver(
              mailer,
              {
                to: user.email,
                purpose: "verify",
                url: accountLink(config.APP_ORIGIN, "verify", token),
              },
              onDeliveryFailure,
            );
          }
        : undefined,
    },
    session: { expiresIn: 60 * 60 * 24, cookieCache: { enabled: false } },
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 5 },
        "/reset-password": { window: 60, max: 5 },
        "/send-verification-email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
      },
    },
    advanced: {
      useSecureCookies: config.APP_ORIGIN.startsWith("https:"),
      // Staff routes overwrite this header. It is the socket address unless that
      // socket is a configured proxy, in which case it is the walked client hop.
      ipAddress: { ipAddressHeaders: ["x-fcom-client-ip"] },
    },
    // Library errors may contain SQL parameters or credentials. The HTTP boundary
    // records operation failures through the application's redacted request logger.
    logger: { disabled: true },
    // Preserve the original cause for safe classification at the request boundary.
    onAPIError: { throw: true },
  });
}

export type StaffAuth = ReturnType<typeof createAuth>;
