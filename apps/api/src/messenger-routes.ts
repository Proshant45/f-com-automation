import type { readMessengerEnvironment } from "@fcom/config";
import { errorDiagnostics } from "@fcom/config";
import { type createInbox, InboxError } from "@fcom/inbox";
import { parseMessages, verifyChallengeToken, verifySignature } from "@fcom/inbox/messenger";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

export type MessengerServices = {
  config: NonNullable<ReturnType<typeof readMessengerEnvironment>>;
  receive: ReturnType<typeof createInbox>["receive"];
};
const challengeSchema = z.object({
  "hub.mode": z.literal("subscribe"),
  "hub.verify_token": z.string().max(1024),
  "hub.challenge": z.string().min(1).max(2048),
});

export async function registerMessengerRoutes(app: FastifyInstance, services: MessengerServices) {
  // Scope the raw parser to webhooks; authentication still receives parsed JSON.
  await app.register(async (webhooks) => {
    webhooks.removeAllContentTypeParsers();
    webhooks.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_request, body, done) => done(null, body),
    );
    // The handshake token is in the query string. Suppress automatic request URL
    // logging for these routes; explicit failures use only safe fields below.
    webhooks.get("/api/webhooks/messenger", { logLevel: "silent" }, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const query = challengeSchema.safeParse(request.query);
      if (
        !query.success ||
        !verifyChallengeToken(
          query.data["hub.verify_token"],
          services.config.META_WEBHOOK_VERIFY_TOKEN,
        )
      )
        return reply.code(403).send({ error: "Webhook verification rejected" });
      return reply.type("text/plain").send(query.data["hub.challenge"]);
    });
    webhooks.post(
      "/api/webhooks/messenger",
      { bodyLimit: 1024 * 1024, logLevel: "silent" },
      async (request, reply) => {
        const signature = request.headers["x-hub-signature-256"];
        if (
          !Buffer.isBuffer(request.body) ||
          !verifySignature(
            request.body,
            typeof signature === "string" ? signature : undefined,
            services.config.META_APP_SECRET,
          )
        )
          return reply.code(401).send({ error: "Invalid webhook signature" });
        let messages: ReturnType<typeof parseMessages>;
        try {
          messages = parseMessages(request.body);
        } catch {
          return reply.code(400).send({ error: "Invalid webhook payload" });
        }
        try {
          await services.receive(messages, services.config.META_APP_ID);
          return reply.type("text/plain").send("EVENT_RECEIVED");
        } catch (error) {
          // request.log inherits silent to protect the challenge URL; bind the same
          // request ID to the parent logger without including any payload fields.
          app.log.error(
            {
              reqId: request.id,
              operation: "messenger-ingest",
              ...(error instanceof InboxError
                ? { failureCategory: error.reason }
                : errorDiagnostics(error)),
            },
            "Messenger ingestion failed",
          );
          return reply.code(503).send({ error: "Webhook storage unavailable" });
        }
      },
    );
  });
}
