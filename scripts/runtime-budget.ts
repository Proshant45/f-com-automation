import { readEnvironment } from "@fcom/config";
import { createDatabase } from "@fcom/db";
import { applyRuntimeCreditCommand, runtimeCreditCommandSchema } from "@fcom/inbox/runtime-credit";

function accepted(operation: string, status: string) {
  if (operation === "install") return status === "installed" || status === "unchanged";
  if (operation === "raise-call-allowance") return status === "raised";
  if (operation === "halt") return status === "halted";
  return operation === "snapshot" && status === "ok";
}

// Operator command. It never discovers credentials, calls a model, sends a
// message or composes automatic replies. Private JSON arrives on stdin.
let database: ReturnType<typeof createDatabase> | undefined;
try {
  const command = runtimeCreditCommandSchema.parse(JSON.parse(await Bun.stdin.text()));
  database = createDatabase(readEnvironment().DATABASE_URL);
  database.pool.on("error", () => console.error("Runtime credit database connection failed"));
  const result = await applyRuntimeCreditCommand(database.db, command);
  const payload = JSON.stringify(result);
  if (!accepted(command.operation, result.status)) {
    console.error(payload);
    process.exitCode = 1;
  } else {
    console.info(payload);
  }
} catch {
  console.error(JSON.stringify({ status: "failed" }));
  process.exitCode = 1;
} finally {
  await database?.close();
}
