import { errorDiagnostics } from "@fcom/config";
import { merchantParamsSchema, teamMemberParamsSchema, teamQuerySchema } from "@fcom/contracts";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance } from "fastify";
import type { StaffServices } from "./staff-routes.ts";
import type { createTeamAdministration } from "./team.ts";

export function registerTeamRoutes(
  app: FastifyInstance,
  staff: StaffServices,
  team: ReturnType<typeof createTeamAdministration>,
) {
  app.get("/api/merchants/:merchantId/team", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      const session = await staff.auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
      });
      if (!session) return reply.code(401).send({ error: "Sign in required" });
      const params = merchantParamsSchema.safeParse(request.params);
      const query = teamQuerySchema.safeParse(request.query);
      if (!params.success || !query.success)
        return reply.code(400).send({ error: "Invalid team request" });
      const result = await team.list(params.data.merchantId, session.user.id, query.data.cursor);
      if (result.status === "unavailable")
        return reply.code(404).send({ error: "Team unavailable" });
      return result.page;
    } catch (error) {
      request.log.error(
        { operation: "team-list", ...errorDiagnostics(error) },
        "Team lookup failed",
      );
      return reply.code(503).send({ error: "Team unavailable" });
    }
  });
  app.delete(
    "/api/merchants/:merchantId/team/:userId",
    { bodyLimit: 1024 },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (request.headers.origin !== staff.origin)
        return reply.code(403).send({ error: "Untrusted origin" });
      try {
        const session = await staff.auth.api.getSession({
          headers: fromNodeHeaders(request.headers),
        });
        if (!session) return reply.code(401).send({ error: "Sign in required" });
        const params = teamMemberParamsSchema.safeParse(request.params);
        if (
          !params.success ||
          Object.keys(request.query ?? {}).length ||
          request.body !== undefined
        )
          return reply.code(400).send({ error: "Invalid team request" });
        const result = await team.removeStaff(
          params.data.merchantId,
          session.user.id,
          params.data.userId,
        );
        if (result.status === "unavailable")
          return reply.code(404).send({ error: "Team unavailable" });
        if (result.status === "owner_protected")
          return reply.code(409).send({ error: "Owner membership cannot be removed here" });
        return reply.code(204).send();
      } catch (error) {
        request.log.error(
          { operation: "team-remove", ...errorDiagnostics(error) },
          "Team removal failed",
        );
        return reply.code(503).send({ error: "Team unavailable" });
      }
    },
  );
}
