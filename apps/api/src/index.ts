import {
  readAuthEmailConfiguration,
  readAuthEnvironment,
  readEnvironment,
  readMessengerEnvironment,
  readMessengerTestConfiguration,
  readPageEnvironment,
} from "@fcom/config";
import { createDatabase } from "@fcom/db";
import { createInbox } from "@fcom/inbox";
import { createMessengerChannel, createResponseWorkflow } from "@fcom/inbox/responses";
import { buildApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import {
  authEmailFailureDiagnostics,
  createOutboxMailer,
  createResendMailer,
} from "./auth-mailer.ts";
import { createInvitations } from "./invitations.ts";
import { createMerchantAccess } from "./merchant-access.ts";
import { createMerchantOnboarding } from "./merchant-onboarding.ts";
import { createTeamAdministration } from "./team.ts";

const env = readEnvironment();
const authEnv = readAuthEnvironment();
const emailConfig = readAuthEmailConfiguration();
const messengerEnv = readMessengerEnvironment();
const messengerTest = await readMessengerTestConfiguration();
const database = createDatabase(env.DATABASE_URL);
const inbox = createInbox(database.db);
// Inbound-only configurations remain supported. A partial outbound configuration
// is rejected rather than silently selecting another Page or Graph version.
const pageEnv = ["META_PAGE_ID", "META_PAGE_ACCESS_TOKEN", "META_GRAPH_VERSION"].some(
  (key) => process.env[key],
)
  ? readPageEnvironment()
  : undefined;
const responses = createResponseWorkflow(
  database,
  pageEnv
    ? {
        pageId: pageEnv.META_PAGE_ID,
        appId: pageEnv.META_APP_ID,
        channel: createMessengerChannel({
          pageId: pageEnv.META_PAGE_ID,
          pageAccessToken: pageEnv.META_PAGE_ACCESS_TOKEN,
          graphVersion: pageEnv.META_GRAPH_VERSION,
        }),
        controlledTest: messengerTest?.scope,
      }
    : {},
);
const mailer =
  emailConfig?.kind === "resend"
    ? createResendMailer(emailConfig)
    : emailConfig?.kind === "outbox"
      ? createOutboxMailer()
      : undefined;
let reportDeliveryFailure = (_error: unknown) => {};
const app = buildApp({
  pingDatabase: database.ping,
  logLevel: env.LOG_LEVEL,
  trustedProxies: env.trustedProxies,
  inbox,
  team: createTeamAdministration(database.db),
  onboarding: createMerchantOnboarding(database.db),
  invitations: createInvitations(database.db),
  responses,
  messenger: messengerEnv ? { config: messengerEnv, receive: inbox.receive } : undefined,
  staff: {
    auth: createAuth(database.db, authEnv, mailer, (error) => reportDeliveryFailure(error)),
    merchants: createMerchantAccess(database.db),
    origin: authEnv.APP_ORIGIN,
    emailDelivery: mailer !== undefined,
  },
});
reportDeliveryFailure = (error) => {
  app.log.error(
    { operation: "auth-email", ...authEmailFailureDiagnostics(error) },
    "Auth email delivery failed",
  );
};
database.pool.on("error", () => app.log.error("Database connection error"));
app.addHook("onClose", () => database.close());

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await app.close();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

try {
  await app.listen({ host: env.API_HOST, port: env.API_PORT });
} catch {
  app.log.error("API failed to start; check configuration and port availability");
  await shutdown();
  process.exitCode = 1;
}
