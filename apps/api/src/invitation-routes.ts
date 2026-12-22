import { clientAddress, errorDiagnostics } from "@fcom/config";
import { merchantParamsSchema } from "@fcom/contracts";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { createInvitations } from "./invitations.ts";
import type { StaffServices } from "./staff-routes.ts";

const createBodySchema = z.strictObject({
  email: z.email().max(254),
});
const listQuerySchema = z.strictObject({ cursor: z.uuid().optional() });
const invitationParamsSchema = merchantParamsSchema.extend({ invitationId: z.uuid() });
const acceptBodySchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(128),
});

function noQuery(request: FastifyRequest) {
  return Object.keys(request.query ?? {}).length === 0;
}

async function actor(request: FastifyRequest, staff: StaffServices, reply: FastifyReply) {
  const session = await staff.auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  if (!session) {
    reply.code(401).send({ error: "Sign in required" });
    return undefined;
  }
  return session.user.id;
}

export function registerInvitationRoutes(
  app: FastifyInstance,
  staff: StaffServices,
  invitations: ReturnType<typeof createInvitations>,
  trustedProxies: readonly string[],
) {
  app.get("/api/merchants/:merchantId/team/invitations", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      const userId = await actor(request, staff, reply);
      if (!userId) return;
      const params = merchantParamsSchema.safeParse(request.params);
      const query = listQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.code(400).send({ error: "Invalid invitation request" });
      const result = await invitations.list(params.data.merchantId, userId, query.data.cursor);
      if (result.status === "unavailable")
        return reply.code(404).send({ error: "Invitations unavailable" });
      return result.page;
    } catch (error) {
      request.log.error(
        { operation: "invitation-list", ...errorDiagnostics(error) },
        "Invitation lookup failed",
      );
      return reply.code(503).send({ error: "Invitations unavailable" });
    }
  });

  app.post(
    "/api/merchants/:merchantId/team/invitations",
    { bodyLimit: 2048 },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (request.headers.origin !== staff.origin)
        return reply.code(403).send({ error: "Untrusted origin" });
      try {
        const userId = await actor(request, staff, reply);
        if (!userId) return;
        const params = merchantParamsSchema.safeParse(request.params);
        const body = createBodySchema.safeParse(request.body);
        if (!params.success || !body.success || !noQuery(request))
          return reply.code(400).send({ error: "Invalid invitation request" });
        const result = await invitations.create(params.data.merchantId, userId, body.data);
        if (result.status === "invalid")
          return reply.code(400).send({ error: "Invalid invitation request" });
        if (result.status === "unavailable")
          return reply.code(404).send({ error: "Invitations unavailable" });
        if (result.status === "already_member")
          return reply.code(409).send({ error: "That person already has access." });
        if (result.status === "already_pending")
          return reply
            .code(409)
            .send({ error: "An invitation for that email is already waiting." });
        return reply.code(201).send({
          invitationId: result.invitationId,
          email: result.email,
          expiresAt: result.expiresAt,
          createdAt: result.createdAt,
          token: result.token,
        });
      } catch (error) {
        request.log.error(
          { operation: "invitation-create", ...errorDiagnostics(error) },
          "Invitation creation failed",
        );
        return reply.code(503).send({ error: "Invitations unavailable" });
      }
    },
  );

  app.delete(
    "/api/merchants/:merchantId/team/invitations/:invitationId",
    { bodyLimit: 1024 },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (request.headers.origin !== staff.origin)
        return reply.code(403).send({ error: "Untrusted origin" });
      try {
        const userId = await actor(request, staff, reply);
        if (!userId) return;
        const params = invitationParamsSchema.safeParse(request.params);
        if (!params.success || !noQuery(request) || request.body !== undefined)
          return reply.code(400).send({ error: "Invalid invitation request" });
        const result = await invitations.revoke(
          params.data.merchantId,
          userId,
          params.data.invitationId,
        );
        if (result.status === "invalid")
          return reply.code(400).send({ error: "Invalid invitation request" });
        if (result.status === "unavailable")
          return reply.code(404).send({ error: "Invitations unavailable" });
        if (result.status === "accepted")
          return reply.code(409).send({ error: "That invitation was already accepted." });
        return reply.code(204).send();
      } catch (error) {
        request.log.error(
          { operation: "invitation-revoke", ...errorDiagnostics(error) },
          "Invitation revocation failed",
        );
        return reply.code(503).send({ error: "Invitations unavailable" });
      }
    },
  );

  app.post("/api/team/invitations/accept", { bodyLimit: 4096 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== staff.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    try {
      const body = acceptBodySchema.safeParse(request.body);
      if (!body.success || !noQuery(request))
        return reply.code(400).send({ error: "Invalid invitation request" });
      const address = clientAddress(request.ip, request.headers["x-forwarded-for"], trustedProxies);
      const result = await invitations.accept(body.data, `invitation-accept:${address}`);
      if (result.status === "retry")
        return reply.code(503).send({ error: "Invitations unavailable" });
      if (result.status === "rate_limited")
        return reply.code(429).send({ error: "Too many attempts. Wait a minute and try again." });
      if (result.status === "password_mismatch")
        return reply.code(401).send({ error: "The password doesn't match the existing account." });
      if (result.status !== "accepted")
        return reply.code(400).send({ error: "Invitation unavailable" });
      return { success: true };
    } catch (error) {
      request.log.error(
        { operation: "invitation-accept", ...errorDiagnostics(error) },
        "Invitation acceptance failed",
      );
      return reply.code(503).send({ error: "Invitations unavailable" });
    }
  });
}
