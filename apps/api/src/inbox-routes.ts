import { errorDiagnostics } from "@fcom/config";
import {
  conversationListQuerySchema,
  conversationParamsSchema,
  inboxQuerySchema,
  merchantParamsSchema,
  timelineQuerySchema,
} from "@fcom/contracts";
import type { createInbox } from "@fcom/inbox";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { StaffServices } from "./staff-routes.ts";

export function registerInboxRoutes(
  app: FastifyInstance,
  staff: StaffServices,
  inbox: ReturnType<typeof createInbox>,
) {
  async function authorize(request: FastifyRequest, reply: FastifyReply) {
    reply.header("Cache-Control", "no-store");
    const session = await staff.auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) {
      reply.code(401).send({ error: "Sign in required" });
      return null;
    }
    const params = merchantParamsSchema.safeParse(request.params);
    if (!params.success) {
      reply.code(400).send({ error: "Invalid merchant ID" });
      return null;
    }
    const merchant = await staff.merchants.findForUser(session.user.id, params.data.merchantId);
    if (!merchant) {
      reply.code(404).send({ error: "Merchant unavailable" });
      return null;
    }
    return { merchant, userId: session.user.id };
  }
  for (const resource of [
    "pages",
    "conversations",
    "conversations/:conversationId",
    "conversations/:conversationId/messages",
    "conversations/:conversationId/timeline",
  ] as const) {
    app.get(`/api/merchants/:merchantId/${resource}`, async (request, reply) => {
      try {
        const authorization = await authorize(request, reply);
        if (!authorization) return reply;
        const { merchant, userId } = authorization;
        if (resource === "pages") return await inbox.pages(merchant.id);
        if (resource === "conversations/:conversationId") {
          const params = conversationParamsSchema.safeParse(request.params);
          if (!params.success) return reply.code(400).send({ error: "Invalid conversation" });
          const conversation = await inbox.conversation(
            merchant.id,
            params.data.conversationId,
            userId,
          );
          if (!conversation) return reply.code(404).send({ error: "Conversation unavailable" });
          return conversation;
        }
        if (resource === "conversations") {
          const query = conversationListQuerySchema.safeParse(request.query);
          if (!query.success)
            return reply.code(400).send({ error: "Invalid conversation filter or pagination" });
          return await inbox.list(merchant.id, query.data.offset, {
            filter: query.data.filter,
            userId,
          });
        }
        if (resource === "conversations/:conversationId/timeline") {
          const params = conversationParamsSchema.safeParse(request.params);
          const query = timelineQuerySchema.safeParse(request.query);
          if (!params.success || !query.success)
            return reply.code(400).send({ error: "Invalid conversation or timeline cursor" });
          const timeline = await inbox.timeline(
            merchant.id,
            params.data.conversationId,
            query.data.cursor,
          );
          if (!timeline) return reply.code(404).send({ error: "Conversation unavailable" });
          return timeline;
        }
        const query = inboxQuerySchema.safeParse(request.query);
        if (!query.success) return reply.code(400).send({ error: "Invalid pagination" });
        const params = conversationParamsSchema.safeParse(request.params);
        if (!params.success) return reply.code(400).send({ error: "Invalid conversation ID" });
        const messages = await inbox.messages(
          merchant.id,
          params.data.conversationId,
          query.data.offset,
        );
        if (!messages) return reply.code(404).send({ error: "Conversation unavailable" });
        return messages;
      } catch (error) {
        request.log.error(
          { operation: "inbox-read", ...errorDiagnostics(error) },
          "Inbox lookup failed",
        );
        return reply.code(503).send({ error: "Inbox unavailable" });
      }
    });
  }
}
