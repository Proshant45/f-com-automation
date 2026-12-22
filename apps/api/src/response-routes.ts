import { errorDiagnostics } from "@fcom/config";
import { controlCommandSchema, conversationParamsSchema, staffReplySchema } from "@fcom/contracts";
import { type createResponseWorkflow, ResponseControlError } from "@fcom/inbox/responses";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { StaffServices } from "./staff-routes.ts";

export function registerResponseRoutes(
  app: FastifyInstance,
  staff: StaffServices,
  workflow: ReturnType<typeof createResponseWorkflow>,
) {
  async function handle(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: "read" | "control" | "reply",
  ) {
    reply.header("Cache-Control", "no-store");
    if (operation !== "read" && request.headers.origin !== staff.origin)
      return reply.code(403).send({ error: "Untrusted origin" });
    try {
      const session = await staff.auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
      });
      if (!session) return reply.code(401).send({ error: "Sign in required" });
      const params = conversationParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid conversation" });
      const { merchantId, conversationId } = params.data;
      if (operation === "read")
        return await workflow.control(merchantId, conversationId, session.user.id);
      const body = (operation === "control" ? controlCommandSchema : staffReplySchema).safeParse(
        request.body,
      );
      if (!body.success) return reply.code(400).send({ error: "Invalid conversation command" });
      return operation === "control"
        ? await workflow.changeControl(merchantId, conversationId, session.user.id, body.data)
        : await workflow.sendStaff(merchantId, conversationId, session.user.id, body.data);
    } catch (error) {
      if (error instanceof ResponseControlError) {
        const messages = {
          not_found: "Conversation unavailable",
          not_assignee:
            "Take over this conversation before replying or handing it back. Only the assignee can do that.",
          stale: "New messages or control changes arrived. Review the conversation and try again.",
          window_closed: "The 24-hour reply window is closed or the message timestamp is invalid.",
          send_unavailable: "Messenger sending is unavailable. Check the Page connection.",
          uncertain_send:
            "A send has an uncertain outcome. Check Messenger before an operator reconciles it; do not resend.",
          action_conflict: "This action ID was already used for different content.",
          access_revoked: "The Page connection is disabled.",
        };
        return reply
          .code(error.reason === "not_found" ? 404 : error.reason === "not_assignee" ? 403 : 409)
          .send({ error: messages[error.reason] });
      }
      request.log.error(
        { operation: "conversation-response", ...errorDiagnostics(error) },
        "Conversation action failed",
      );
      return reply.code(503).send({
        error: "Conversation action unavailable. Refresh to check its status before retrying.",
      });
    }
  }
  app.get("/api/merchants/:merchantId/conversations/:conversationId/control", (request, reply) =>
    handle(request, reply, "read"),
  );
  app.post(
    "/api/merchants/:merchantId/conversations/:conversationId/control",
    { bodyLimit: 8192 },
    (request, reply) => handle(request, reply, "control"),
  );
  app.post(
    "/api/merchants/:merchantId/conversations/:conversationId/replies",
    { bodyLimit: 8192 },
    (request, reply) => handle(request, reply, "reply"),
  );
}
