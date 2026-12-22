import { Command, createCheckpointProbe, createPostgresCheckpointer } from "@fcom/agent";
import { readEnvironment } from "@fcom/config";
import { probeQueue } from "@fcom/contracts";
import { createDatabase, createQueue, prepareQueue } from "@fcom/db";
import { merchants } from "@fcom/db/schema";
import { buildApp } from "../apps/api/src/app.ts";

const env = readEnvironment();
const database = createDatabase(env.DATABASE_URL);
const queue = createQueue(env.DATABASE_URL);
const saver = createPostgresCheckpointer(env.DATABASE_URL, () =>
  console.error("Diagnostic checkpoint connection error"),
);
const probeId = crypto.randomUUID();
const threadId = `probe:${probeId}`;
const config = { configurable: { thread_id: threadId } };
const app = buildApp({ pingDatabase: database.ping, logLevel: "silent" });
let worker: ReturnType<typeof Bun.spawn> | undefined;
let jobId: string | null = null;
queue.on("error", () => console.error("Diagnostic queue error"));

async function stopWorker() {
  if (!worker) return;
  const process = worker;
  worker = undefined;
  process.kill("SIGTERM");
  const timeout = setTimeout(() => process.kill("SIGKILL"), 5000);
  try {
    await process.exited;
  } finally {
    clearTimeout(timeout);
  }
}

try {
  await database.ping();
  await database.db.select().from(merchants).limit(0);
  const readiness = await app.inject("/health/ready");
  if (readiness.statusCode !== 200) throw new Error("API readiness failed");
  await saver.setup();
  await prepareQueue(queue);

  worker = Bun.spawn([process.execPath, "scripts/checkpoint-probe-worker.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, DATABASE_URL: env.DATABASE_URL, LOG_LEVEL: "error" },
    stdout: "inherit",
    stderr: "inherit",
  });
  jobId = await queue.send(probeQueue, { probeId });
  if (!jobId) throw new Error("Queue did not accept diagnostic job");
  const deadline = Date.now() + 25000;
  let completed = false;
  while (Date.now() < deadline) {
    if (worker.exitCode !== null) throw new Error("Worker exited before processing diagnostic job");
    const job = await queue.getJobById(probeQueue, jobId);
    if (job?.state === "failed") throw new Error("Diagnostic job failed");
    if (job?.state === "completed") {
      completed = true;
      break;
    }
    await Bun.sleep(250);
  }
  if (!completed) throw new Error("Timed out waiting for diagnostic job");

  // Kill the worker process before reading and resuming its persisted checkpoint.
  await stopWorker();
  const recovered = createCheckpointProbe(saver);
  const paused = await recovered.getState(config);
  if (!paused.next.includes("await_confirmation")) throw new Error("Paused checkpoint missing");
  await recovered.invoke(new Command({ resume: { probeId, confirmed: true } }), config);
  const result = await recovered.getState(config);
  if (!result.values.verified || result.next.length !== 0)
    throw new Error("Checkpoint resume failed");
  console.info(
    "Smoke passed: migration, API readiness, queue delivery, worker exit and PostgreSQL checkpoint resume.",
  );
} finally {
  await stopWorker();
  try {
    if (jobId) await queue.deleteJob(probeQueue, jobId);
    await saver.deleteThread(threadId);
  } finally {
    await Promise.allSettled([app.close(), queue.stop(), saver.end(), database.close()]);
  }
}
