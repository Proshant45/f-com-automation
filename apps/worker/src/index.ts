import { createLoggerOptions, errorDiagnostics, readEnvironment } from "@fcom/config";
import { createDatabase } from "@fcom/db";
import { createInbox } from "@fcom/inbox";
import { createResponseWorkflow } from "@fcom/inbox/responses";
import pino from "pino";
import { consumeInbox } from "./inbox-worker.ts";
import { createResponseDiagnostics } from "./response-diagnostics.ts";

const env = readEnvironment();
const logger = pino(createLoggerOptions(env.LOG_LEVEL));
const database = createDatabase(env.DATABASE_URL);
database.pool.on("error", (error) =>
  logger.error(
    { operation: "inbox-pool", ...errorDiagnostics(error) },
    "Inbox database connection error",
  ),
);
const inboxStop = new AbortController();
const inbox = createInbox(database.db);
// No live model or automated channel is composed while the candidate is unreleased.
// The PostgreSQL per-merchant allowance is intentionally not consulted here.
// A reviewed release must supply merchant-bound model, catalog and channel
// dependencies and admit each model attempt before any customer send.
const responses = createResponseWorkflow(database, {
  onEvent: createResponseDiagnostics(env.LOG_LEVEL),
});
let inboxConsumer: Promise<void> | undefined;

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  inboxStop.abort();
  const results = await Promise.allSettled([inboxConsumer]);
  const closed = await Promise.allSettled([database.close()]);
  if ([...results, ...closed].some((result) => result.status === "rejected")) {
    logger.error({ operation: "worker-shutdown" }, "Worker cleanup failed");
    process.exitCode = 1;
  }
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

try {
  await database.ping();
  inboxConsumer = consumeInbox(
    {
      async processNext() {
        const receipt = await inbox.processNext();
        if (receipt) return receipt;
        await responses.processNext(inboxStop.signal);
        return null;
      },
    },
    inboxStop.signal,
    (error) =>
      logger.error(
        { operation: "inbox-process", ...errorDiagnostics(error) },
        "Inbox processing failed; receipt retained for retry",
      ),
  ).catch(async (error) => {
    logger.error(
      { operation: "inbox-loop", ...errorDiagnostics(error) },
      "Inbox consumer stopped unexpectedly",
    );
    process.exitCode = 1;
    // Schedule shutdown after this promise settles so it cannot await itself.
    queueMicrotask(() => {
      void shutdown();
    });
  });
  logger.info("Worker ready; inbox processing enabled, automatic response release gate closed");
} catch (error) {
  logger.error(
    { operation: "worker-startup", ...errorDiagnostics(error) },
    "Worker failed to start; check database availability and configuration",
  );
  await shutdown();
  process.exitCode = 1;
}
