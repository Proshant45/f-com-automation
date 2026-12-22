import { readEnvironment } from "@fcom/config";
import { conversationParamsSchema, pageBindingSchema, reconcileSendSchema } from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { createResponseWorkflow, ResponseControlError } from "@fcom/inbox/responses";

// An operator supplies this only AFTER inspecting Messenger to resolve an
// uncertain send. It never resends content and never reads provider credentials.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Reconciliation database connection failed"));
try {
  const input: unknown = JSON.parse(await Bun.stdin.text());
  const identity = pageBindingSchema.shape.ownerUserId;
  const params = conversationParamsSchema
    .extend({ ownerUserId: identity, send: reconcileSendSchema })
    .strict()
    .parse(input);
  const result = await createResponseWorkflow(database).reconcile(
    params.merchantId,
    params.conversationId,
    params.ownerUserId,
    params.send,
  );
  console.info(result);
} catch (error) {
  console.error(
    {
      reason:
        error instanceof ResponseControlError
          ? error.reason
          : "invalid_configuration_or_database_failure",
    },
    "Reconciliation failed; credentials and customer data omitted.",
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
