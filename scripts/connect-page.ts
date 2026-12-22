import { readEnvironment, readPageEnvironment } from "@fcom/config";
import { pageBindingSchema } from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { connectPage, InboxError } from "@fcom/inbox";
import { PageVerificationError, verifyPage } from "@fcom/inbox/messenger";

const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Page connection database error"));
try {
  const input: unknown = JSON.parse(await Bun.stdin.text());
  const binding = pageBindingSchema.safeParse(input);
  if (!binding.success) throw new Error("Invalid binding input");
  const config = readPageEnvironment();
  const page = await verifyPage({
    pageId: config.META_PAGE_ID,
    appId: config.META_APP_ID,
    pageAccessToken: config.META_PAGE_ACCESS_TOKEN,
    graphVersion: config.META_GRAPH_VERSION,
  });
  const connection = await connectPage(database.db, { ...binding.data, ...page });
  console.info({
    connectionId: connection.id,
    status: "Page identity and messages subscription verified",
  });
} catch (error) {
  console.error(
    {
      reason:
        error instanceof InboxError || error instanceof PageVerificationError
          ? error.reason
          : "invalid_configuration_or_database_failure",
    },
    "Page connection failed; check setup. Credentials and provider payloads are omitted.",
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
