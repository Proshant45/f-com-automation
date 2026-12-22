import { clientAddress, errorDiagnostics } from "@fcom/config";
import { accountRegistrationSchema, merchantParamsSchema } from "@fcom/contracts";
import { isAPIError } from "better-auth/api";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { StaffAuth } from "./auth.ts";
import type { createMerchantAccess } from "./merchant-access.ts";

export type StaffServices = {
  auth: Pick<StaffAuth, "handler"> & {
    api: {
      getSession(input: { headers: Headers }): Promise<{
        user: { id: string; name: string; email?: string; emailVerified?: boolean };
      } | null>;
    };
  };
  merchants: ReturnType<typeof createMerchantAccess>;
  origin: string;
  emailDelivery?: boolean;
};

export function registerStaffRoutes(
  app: FastifyInstance,
  services: StaffServices,
  trustedProxies: readonly string[] = [],
) {
  function headersFor(request: FastifyRequest) {
    const headers = fromNodeHeaders(request.headers);
    // Better Auth reads only this server-written header. The socket address
    // stays authoritative until that socket is one of the configured proxies.
    headers.set(
      "x-fcom-client-ip",
      clientAddress(request.ip, request.headers["x-forwarded-for"], trustedProxies),
    );
    return headers;
  }

  // Only expose the operations implemented by this pilot. Account management and
  // registration endpoints must not become public merely by installing a plugin.
  for (const operation of ["sign-in/email", "sign-out"]) {
    app.post(`/api/auth/${operation}`, { bodyLimit: 8192 }, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      // Require an explicit same-origin browser request, including before sign-in.
      if (request.headers.origin !== services.origin) {
        return reply.code(403).send({ error: "Untrusted origin" });
      }
      try {
        const response = await services.auth.handler(
          new Request(`${services.origin}/api/auth/${operation}`, {
            method: "POST",
            headers: headersFor(request),
            body: JSON.stringify(request.body ?? {}),
          }),
        );
        reply.code(response.status);
        for (const [key, value] of response.headers) {
          if (key !== "set-cookie" && key !== "content-length") reply.header(key, value);
        }
        const cookies = response.headers.getSetCookie();
        if (cookies.length) reply.header("set-cookie", cookies);
        if (response.status >= 500) {
          request.log.error(
            { operation, failureCategory: "provider_response", providerStatus: response.status },
            "Authentication provider failed",
          );
          return reply.code(503).send({ error: "Authentication unavailable" });
        }
        // Sessions travel only in HttpOnly cookies; omit the provider's token-bearing body.
        return reply.send(
          response.ok ? { success: true } : { error: "Authentication request rejected" },
        );
      } catch (error) {
        if (isAPIError(error) && error.statusCode >= 400 && error.statusCode < 500) {
          return reply.code(error.statusCode).send({ error: "Authentication request rejected" });
        }
        request.log.error(
          { operation, ...errorDiagnostics(error) },
          "Authentication request failed",
        );
        return reply.code(503).send({ error: "Authentication unavailable" });
      }
    });
  }

  const emailAddress = z.email().max(254);
  const resetRequestSchema = z.strictObject({ email: emailAddress });
  const resetSchema = z.strictObject({
    token: z.string().min(16).max(200),
    newPassword: z.string().min(12).max(128),
  });
  const verifySchema = z.strictObject({ token: z.string().min(20).max(4000) });

  async function forwardAuth(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: string,
    target: string,
    body?: unknown,
  ) {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== services.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    try {
      const response = await services.auth.handler(
        new Request(target, {
          method: body === undefined ? "GET" : "POST",
          headers: headersFor(request),
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      if (response.status >= 500) {
        request.log.error(
          { operation, failureCategory: "provider_response", providerStatus: response.status },
          "Authentication provider failed",
        );
        return reply.code(503).send({ error: "Authentication unavailable" });
      }
      return reply
        .code(response.ok ? 200 : response.status)
        .send(response.ok ? { success: true } : { error: "Authentication request rejected" });
    } catch (error) {
      if (isAPIError(error) && error.statusCode >= 400 && error.statusCode < 500)
        return reply.code(error.statusCode).send({ error: "Authentication request rejected" });
      request.log.error({ operation, ...errorDiagnostics(error) }, "Authentication request failed");
      return reply.code(503).send({ error: "Authentication unavailable" });
    }
  }

  function emailUnavailable(reply: FastifyReply) {
    return reply.code(503).send({ error: "Email delivery is not configured" });
  }

  app.get("/api/auth/registration", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { available: services.emailDelivery === true };
  });

  app.post("/api/auth/register", { bodyLimit: 4096 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== services.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    if (!services.emailDelivery) return emailUnavailable(reply);
    const body = accountRegistrationSchema.safeParse(request.body);
    if (!body.success || Object.keys(request.query ?? {}).length)
      return reply.code(400).send({ error: "Invalid registration request" });
    // Better Auth's autoSignIn:false gives existing/new addresses the same
    // response. Do not expose its user projection or session/token fields.
    return forwardAuth(
      request,
      reply,
      "register",
      `${services.origin}/api/auth/sign-up/email`,
      body.data,
    );
  });

  app.post("/api/auth/request-password-reset", { bodyLimit: 2048 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== services.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    if (!services.emailDelivery) return emailUnavailable(reply);
    const body = resetRequestSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid authentication request" });
    return forwardAuth(
      request,
      reply,
      "request-password-reset",
      `${services.origin}/api/auth/request-password-reset`,
      {
        email: body.data.email.toLowerCase(),
      },
    );
  });

  app.post("/api/auth/reset-password", { bodyLimit: 4096 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = resetSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid authentication request" });
    return forwardAuth(
      request,
      reply,
      "reset-password",
      `${services.origin}/api/auth/reset-password`,
      body.data,
    );
  });

  app.post("/api/auth/send-verification-email", { bodyLimit: 1024 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== services.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    if (!services.emailDelivery) return emailUnavailable(reply);
    if (
      request.body !== undefined &&
      request.body !== null &&
      !(typeof request.body === "object" && Object.keys(request.body).length === 0)
    )
      return reply.code(400).send({ error: "Invalid authentication request" });
    try {
      const session = await services.auth.api.getSession({ headers: headersFor(request) });
      if (!session?.user.email) return reply.code(401).send({ error: "Sign in required" });
      return forwardAuth(
        request,
        reply,
        "send-verification-email",
        `${services.origin}/api/auth/send-verification-email`,
        { email: session.user.email },
      );
    } catch (error) {
      request.log.error(
        { operation: "send-verification-email", ...errorDiagnostics(error) },
        "Authentication request failed",
      );
      return reply.code(503).send({ error: "Authentication unavailable" });
    }
  });

  app.post("/api/auth/verify-email", { bodyLimit: 8192 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = verifySchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid authentication request" });
    const target = new URL(`${services.origin}/api/auth/verify-email`);
    target.searchParams.set("token", body.data.token);
    return forwardAuth(request, reply, "verify-email", target.toString());
  });

  app.get("/api/session", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      const session = await services.auth.api.getSession({ headers: headersFor(request) });
      if (!session) return reply.code(401).send({ error: "Sign in required" });
      return {
        user: {
          id: session.user.id,
          name: session.user.name,
          emailVerified: session.user.emailVerified === true,
        },
        merchants: await services.merchants.listForUser(session.user.id),
      };
    } catch (error) {
      request.log.error(
        { operation: "staff-session", ...errorDiagnostics(error) },
        "Staff session lookup failed",
      );
      return reply.code(503).send({ error: "Workspace unavailable" });
    }
  });

  app.get("/api/merchants/:merchantId", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      const session = await services.auth.api.getSession({ headers: headersFor(request) });
      if (!session) return reply.code(401).send({ error: "Sign in required" });
      const params = merchantParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid merchant ID" });
      const merchant = await services.merchants.findForUser(
        session.user.id,
        params.data.merchantId,
      );
      // Missing merchants and non-membership are indistinguishable to callers.
      if (!merchant) return reply.code(404).send({ error: "Merchant unavailable" });
      return merchant;
    } catch (error) {
      request.log.error(
        { operation: "merchant-access", ...errorDiagnostics(error) },
        "Merchant access lookup failed",
      );
      return reply.code(503).send({ error: "Workspace unavailable" });
    }
  });
}
