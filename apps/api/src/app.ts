import { createLoggerOptions, type LogLevel } from "@fcom/config";
import type { Readiness } from "@fcom/contracts";
import type { createInbox } from "@fcom/inbox";
import type { createResponseWorkflow } from "@fcom/inbox/responses";
import Fastify from "fastify";
import { registerInboxRoutes } from "./inbox-routes.ts";
import { registerInvitationRoutes } from "./invitation-routes.ts";
import type { createInvitations } from "./invitations.ts";
import type { createMerchantOnboarding } from "./merchant-onboarding.ts";
import { registerMerchantOnboardingRoutes } from "./merchant-onboarding-routes.ts";
import { type MessengerServices, registerMessengerRoutes } from "./messenger-routes.ts";
import { registerResponseRoutes } from "./response-routes.ts";
import { registerStaffRoutes, type StaffServices } from "./staff-routes.ts";
import type { createTeamAdministration } from "./team.ts";
import { registerTeamRoutes } from "./team-routes.ts";

export function buildApp(options: {
  pingDatabase: () => Promise<void>;
  logLevel?: LogLevel;
  staff?: StaffServices;
  inbox?: ReturnType<typeof createInbox>;
  responses?: ReturnType<typeof createResponseWorkflow>;
  messenger?: MessengerServices;
  team?: ReturnType<typeof createTeamAdministration>;
  invitations?: ReturnType<typeof createInvitations>;
  trustedProxies?: readonly string[];
  onboarding?: ReturnType<typeof createMerchantOnboarding>;
}) {
  // Fastify adds a per-request `reqId` to request logs; use `request.log` in handlers to keep it.
  // Forwarded host and protocol stay untrusted. Only the sign-in address may
  // come from a proxy, and only through the explicit list below.
  const app = Fastify({ logger: createLoggerOptions(options.logLevel ?? "info") });
  if (options.staff) registerStaffRoutes(app, options.staff, options.trustedProxies ?? []);
  if (options.staff && options.onboarding)
    registerMerchantOnboardingRoutes(app, options.staff, options.onboarding);
  if (options.staff && options.team) registerTeamRoutes(app, options.staff, options.team);
  if (options.staff && options.invitations)
    registerInvitationRoutes(app, options.staff, options.invitations, options.trustedProxies ?? []);
  if (options.staff && options.inbox) registerInboxRoutes(app, options.staff, options.inbox);
  if (options.staff && options.responses)
    registerResponseRoutes(app, options.staff, options.responses);
  const messenger = options.messenger;
  if (messenger) app.register(async (routes) => registerMessengerRoutes(routes, messenger));

  app.get("/health/live", async () => ({ status: "ok", service: "api" }));
  app.get("/health/ready", async (_request, reply) => {
    try {
      await options.pingDatabase();
      return { status: "ready", service: "api", database: "connected" } satisfies Readiness;
    } catch {
      reply.code(503);
      return { status: "unavailable", service: "api", database: "unavailable" } satisfies Readiness;
    }
  });

  return app;
}
