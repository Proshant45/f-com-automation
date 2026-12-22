import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createTrendMerchCatalog } from "@fcom/agent/catalog";
import {
  createMetaResponseModel,
  ModelBudgetError,
  ModelProviderError,
  modelExperimentConfigSchema,
} from "@fcom/agent/providers";
import {
  errorDiagnostics,
  messengerTestIncludes,
  readEnvironment,
  readMessengerTestConfiguration,
  readPageEnvironment,
} from "@fcom/config";
import { createDatabase, type DatabaseClient } from "@fcom/db";
import { createInbox } from "@fcom/inbox";
import { createMessengerChannel, createResponseWorkflow } from "@fcom/inbox/responses";
import { consumeInbox } from "../apps/worker/src/inbox-worker.ts";
import { openExistingMessengerTestLedger } from "../apps/worker/src/messenger-test-ledger.ts";
import { stopTestOnFenceFailure } from "../apps/worker/src/messenger-test-lifecycle.ts";
import { boundMessengerTestModel } from "../apps/worker/src/messenger-test-model.ts";
import { createResponseDiagnostics } from "../apps/worker/src/response-diagnostics.ts";
import { captureModelImplementation } from "./model-provenance.ts";

const args = process.argv.slice(2);
if (args.length !== 3 || args[0] !== "--allow-credit-use" || args[1] !== "--config" || !args[2]) {
  console.error(
    "Usage: bun --env-file=.env scripts/run-messenger-test.ts --allow-credit-use --config PRIVATE_CONFIG",
  );
  process.exit(2);
}

let operation = "controlled-test-configuration";
let conversationId: string | undefined;
let failed = false;
function reportFailure(operation: string, error: unknown) {
  console.error(
    JSON.stringify({
      operation,
      conversationId,
      ...errorDiagnostics(error),
      ...(error instanceof ModelBudgetError || error instanceof ModelProviderError
        ? { reason: error.reason }
        : {}),
    }),
  );
}
function fail(operation: string, error: unknown) {
  failed = true;
  process.exitCode = 1;
  reportFailure(operation, error);
}
try {
  const config = await readMessengerTestConfiguration({ FCOM_MESSENGER_TEST_CONFIG: args[2] });
  if (
    !config ||
    !messengerTestIncludes(config.scope, config.scope.merchantId, config.scope.conversationId)
  )
    throw Error("Inactive controlled test");
  conversationId = config.scope.conversationId;
  operation = "controlled-test-ledger";
  const experiment = modelExperimentConfigSchema.parse(
    JSON.parse(await readFile(config.experimentConfigPath, "utf8")),
  );
  const root = await realpath(resolve(".local"));
  // Require the already existing ledger, never create a new experiment for this test.
  const ledgerPath = await realpath(resolve(experiment.ledgerPath));
  if (!ledgerPath.startsWith(`${root}/`)) throw Error("Private existing ledger required");
  using ledger = openExistingMessengerTestLedger(ledgerPath, experiment.budget);
  const accounting = ledger.snapshot();
  if (
    accounting.halted ||
    accounting.calls < config.baselineCalls ||
    accounting.calls >= config.baselineCalls + config.maxCalls
  )
    throw Error("Controlled test allowance unavailable");
  operation = "controlled-test-candidate";
  const implementation = await captureModelImplementation();
  const model = createMetaResponseModel({
    allowCreditUse: true,
    apiKey: process.env.META_API_KEY ?? "",
    settings: experiment.settings,
    implementationRevision: implementation.revision,
    ledger,
  });
  if (model.fingerprint !== config.expectedCandidateFingerprint)
    throw Error("Frozen candidate mismatch");
  operation = "controlled-test-catalog-channel";
  const catalog = createTrendMerchCatalog(config.catalog);
  const page = readPageEnvironment();
  const database = createDatabase(readEnvironment().DATABASE_URL);
  const stop = new AbortController();
  database.pool.on("error", (error) => {
    stop.abort();
    fail("controlled-test-pool", error);
  });
  const abort = () => stop.abort();
  const timer = setTimeout(abort, Date.parse(config.scope.expiresAt) - Date.now());
  process.once("SIGTERM", abort);
  process.once("SIGINT", abort);
  let guard: DatabaseClient | undefined;
  let workflow: ReturnType<typeof createResponseWorkflow> | undefined;
  let armed = false;
  try {
    operation = "controlled-test-fence";
    guard = await database.pool.connect();
    stopTestOnFenceFailure(guard, stop, (error) => fail("controlled-test-fence", error));
    const lock = await guard.query("select pg_try_advisory_lock(hashtextextended($1,0)) locked", [
      `messenger-test:${config.scope.conversationId}`,
    ]);
    if (lock.rows[0]?.locked !== true) throw Error("Controlled test already running");
    operation = "controlled-test-owner-scope";
    const permitted = await guard.query(
      `select c.customer_id from conversations c join page_connections p on p.id=c.page_connection_id
       join merchant_memberships m on m.merchant_id=p.merchant_id
       where c.id=$1 and p.merchant_id=$2 and m.user_id=$3 and m.role='owner'
       and p.enabled and p.page_id=$4 and p.app_id=$5`,
      [
        config.scope.conversationId,
        config.scope.merchantId,
        config.ownerUserId,
        page.META_PAGE_ID,
        page.META_APP_ID,
      ],
    );
    const customerId: unknown = permitted.rows[0]?.customer_id;
    if (typeof customerId !== "string" || !customerId)
      throw Error("Controlled test scope unavailable");
    const messenger = createMessengerChannel({
      pageId: page.META_PAGE_ID,
      pageAccessToken: page.META_PAGE_ACCESS_TOKEN,
      graphVersion: page.META_GRAPH_VERSION,
    });
    const bounded = boundMessengerTestModel(model, ledger, {
      baselineCalls: config.baselineCalls,
      maxCalls: config.maxCalls,
      expiresAt: config.scope.expiresAt,
    });
    workflow = createResponseWorkflow(database, {
      onEvent: createResponseDiagnostics(readEnvironment().LOG_LEVEL),
      pageId: page.META_PAGE_ID,
      appId: page.META_APP_ID,
      controlledTest: config.scope,
      channel: {
        send(action, options) {
          if (
            action.customerId !== customerId ||
            action.pageId !== page.META_PAGE_ID ||
            !messengerTestIncludes(
              config.scope,
              config.scope.merchantId,
              config.scope.conversationId,
            )
          )
            return Promise.resolve({ status: "rejected" });
          return messenger.send(action, options);
        },
      },
      automation: {
        released: false,
        modelFor(merchantId) {
          if (merchantId !== config.scope.merchantId) throw Error("Controlled test scope mismatch");
          return bounded;
        },
        catalogFor(merchantId) {
          if (merchantId !== config.scope.merchantId) throw Error("Controlled test scope mismatch");
          return catalog;
        },
      },
    });
    operation = "controlled-test-activation";
    if (
      stop.signal.aborted ||
      !messengerTestIncludes(config.scope, config.scope.merchantId, config.scope.conversationId)
    )
      throw Error("Controlled test stopped before activation");
    let control = await workflow.control(
      config.scope.merchantId,
      config.scope.conversationId,
      config.ownerUserId,
    );
    control = await workflow.changeControl(
      config.scope.merchantId,
      config.scope.conversationId,
      config.ownerUserId,
      { operation: "takeover", controlRevision: control.controlRevision },
    );
    armed = true;
    if (stop.signal.aborted) throw Error("Controlled test stopped before handback");
    await workflow.changeControl(
      config.scope.merchantId,
      config.scope.conversationId,
      config.ownerUserId,
      { operation: "handback", controlRevision: control.controlRevision },
    );
    const responses = workflow;
    const inbox = createInbox(database.db);
    console.info(
      "Controlled Messenger test ready; waiting for a fresh message in the allowlisted conversation.",
    );
    operation = "controlled-test-consumer";
    await consumeInbox(
      {
        async processNext() {
          if (ledger.snapshot().calls >= config.baselineCalls + config.maxCalls) {
            stop.abort();
            return null;
          }
          const receipt = await inbox.processNext(config.scope);
          if (receipt) return receipt;
          await responses.processNext(stop.signal);
          return null;
        },
      },
      stop.signal,
      (error) => reportFailure("controlled-test-process", error),
    );
  } finally {
    stop.abort();
    clearTimeout(timer);
    process.removeListener("SIGTERM", abort);
    process.removeListener("SIGINT", abort);
    try {
      if (armed && workflow) {
        const control = await workflow.control(
          config.scope.merchantId,
          config.scope.conversationId,
          config.ownerUserId,
        );
        if (control.mode === "ai")
          await workflow.changeControl(
            config.scope.merchantId,
            config.scope.conversationId,
            config.ownerUserId,
            { operation: "takeover", controlRevision: control.controlRevision },
          );
      }
    } catch (error) {
      fail("controlled-test-return-control", error);
    } finally {
      // A destroyed connection releases the session-level single-test lock even
      // when shutdown follows an infrastructure failure.
      try {
        guard?.release(true);
      } catch (error) {
        fail("controlled-test-fence-close", error);
      }
      try {
        await database.close();
      } catch (error) {
        fail("controlled-test-database-close", error);
      }
    }
  }
  console.info(
    JSON.stringify({
      status: failed ? "failed" : "stopped",
      modelReservations: ledger.snapshot().calls - config.baselineCalls,
    }),
  );
} catch (error) {
  fail(operation, error);
}
