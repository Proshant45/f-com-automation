import { probeQueue } from "@fcom/contracts";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { PgBoss } from "pg-boss";
import * as schema from "./schema.ts";

export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  });
  return {
    pool,
    db: drizzle(pool, { schema }),
    async ping() {
      await pool.query("select 1");
    },
    close: () => pool.end(),
  };
}

export function createQueue(connectionString: string) {
  return new PgBoss({ connectionString, schema: "pgboss" });
}

export type DatabaseClient = pg.PoolClient;

export async function prepareQueue(queue: PgBoss) {
  await queue.start();
  await queue.createQueue(probeQueue, { retryLimit: 0, expireInSeconds: 30 });
}
