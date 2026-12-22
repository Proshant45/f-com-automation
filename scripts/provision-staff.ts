import { readEnvironment } from "@fcom/config";
import { createDatabase } from "@fcom/db";
import { provisionStaff } from "../apps/api/src/provision-staff.ts";

// Read secrets from stdin, never process arguments or logs. The caller supplies
// an operator-controlled JSON file and deletes it after successful provisioning.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Staff provisioning database connection failed"));
try {
  const input: unknown = JSON.parse(await Bun.stdin.text());
  console.info(await provisionStaff(database.db, input));
} catch {
  console.error(
    "Provisioning failed. Check input, migrations, duplicate email and merchant ID. No partial account or merchant was saved.",
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
