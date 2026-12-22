import { errorDiagnostics } from "@fcom/config";
import { merchantCreationSchema } from "@fcom/contracts";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance } from "fastify";
import type { createMerchantOnboarding } from "./merchant-onboarding.ts";
import type { StaffServices } from "./staff-routes.ts";

export function registerMerchantOnboardingRoutes(
  app: FastifyInstance,
  staff: StaffServices,
  onboarding: ReturnType<typeof createMerchantOnboarding>,
) {
  app.post("/api/merchants", { bodyLimit: 2048 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== staff.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    try {
      const session = await staff.auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
      });
      if (!session) return reply.code(401).send({ error: "Sign in required" });
      const body = merchantCreationSchema.safeParse(request.body);
      if (!body.success || Object.keys(request.query ?? {}).length)
        return reply.code(400).send({ error: "Invalid merchant request" });
      const result = await onboarding.create(session.user.id, body.data);
      switch (result.status) {
        case "invalid":
          return reply.code(400).send({ error: "Invalid merchant request" });
        case "unavailable":
          return reply.code(404).send({ error: "Merchant creation unavailable" });
        case "verification_required":
          return reply.code(403).send({ error: "Verify your email before creating a workspace" });
        case "rate_limited":
          return reply
            .code(429)
            .send({ error: "Too many workspaces created. Wait a minute and try again." });
        case "conflict":
          return reply
            .code(409)
            .send({ error: "This creation request was already used with another name" });
        case "created":
          return reply
            .code(result.replay ? 200 : 201)
            .send({ merchant: result.merchant, replay: result.replay });
      }
    } catch (error) {
      request.log.error(
        { operation: "merchant-create", ...errorDiagnostics(error) },
        "Merchant creation failed",
      );
      return reply
        .code(503)
        .send({ error: "Workspace creation couldn’t be confirmed. Retry the same request." });
    }
  });
}
