import { createCheckpointProbe, createPostgresCheckpointer } from "@fcom/agent";
import { readEnvironment } from "@fcom/config";
import { checkpointProbeSchema, probeQueue } from "@fcom/contracts";
import { createQueue, prepareQueue } from "@fcom/db";

// Smoke-test infrastructure only. The application worker consumes inbox receipts
// directly and has no queue or LangGraph startup dependency.
const env = readEnvironment();
const queue = createQueue(env.DATABASE_URL);
const checkpointer = createPostgresCheckpointer(env.DATABASE_URL, () =>
  console.error("Diagnostic checkpoint connection error"),
);
const graph = createCheckpointProbe(checkpointer);
queue.on("error", () => console.error("Diagnostic queue connection or execution error"));

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  // Finish queue work before closing the checkpointer used by its handlers.
  const results = await Promise.allSettled([queue.stop({ graceful: true })]);
  const closed = await Promise.allSettled([checkpointer.end()]);
  if ([...results, ...closed].some((result) => result.status === "rejected")) {
    console.error("Diagnostic worker cleanup failed");
    process.exitCode = 1;
  }
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

try {
  await checkpointer.setup();
  await prepareQueue(queue);
  if (stopping) {
    await queue.stop({ graceful: true });
  } else {
    await queue.work(probeQueue, async (jobs) => {
      for (const job of jobs) {
        const { probeId } = checkpointProbeSchema.parse(job.data);
        await graph.invoke(
          { probeId, verified: false },
          { configurable: { thread_id: `probe:${probeId}` } },
        );
      }
    });
  }
} catch {
  console.error("Diagnostic worker failed to start or process its queue");
  await shutdown();
  process.exitCode = 1;
}
