import { readEnvironment } from "@fcom/config";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./index.ts";

const database = createDatabase(readEnvironment().DATABASE_URL);
try {
  await migrate(database.db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  console.info("Database migrations applied.");
} finally {
  await database.close();
}
