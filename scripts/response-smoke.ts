import assert from "node:assert/strict";
import { ModelBudgetError } from "@fcom/agent/providers";
import type { ResponseModel } from "@fcom/agent/response";
import { readEnvironment } from "@fcom/config";
import { conversationListSchema, timelinePageSchema, timelineQuerySchema } from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { connectPage, createInbox } from "@fcom/inbox";
import { createResponseWorkflow, ResponseControlError } from "@fcom/inbox/responses";
import { buildApp } from "../apps/api/src/app.ts";
import { createAuth } from "../apps/api/src/auth.ts";
import { createMerchantAccess } from "../apps/api/src/merchant-access.ts";
import { provisionStaff } from "../apps/api/src/provision-staff.ts";
import type { MessageChannel } from "../packages/inbox/src/sending.ts";

// Isolated migrated PostgreSQL only. All catalog/model/channel I/O is synthetic.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Response smoke pool error"));
const inbox = createInbox(database.db);
const run = crypto.randomUUID();
const owners: { userId: string; merchantId: string }[] = [];
const password = `synthetic-password-${run}`;
const origin = "http://localhost:5173";
let sends = 0;
let sender: MessageChannel["send"] = async () => ({
  status: "accepted",
  providerMessageId: `synthetic-${++sends}`,
});
const channel: MessageChannel = { send: (action, options) => sender(action, options) };
const pageId = `synthetic-response-${run}`,
  appId = "synthetic-app";
let modelCalls = 0;
let complete: ResponseModel["complete"] = async () => {
  modelCalls++;
  return {
    kind: "final",
    proposal: { kind: "clarify", missing: "product", text: "Which T-shirt?" },
  };
};
const model: ResponseModel = { complete: (input, options) => complete(input, options) };
const workflow = createResponseWorkflow(database, {
  channel,
  pageId,
  appId,
  sendTimeoutMs: 20,
  automation: {
    released: true,
    modelFor: () => model,
    catalogFor: () => ({ search: async () => [], getProduct: async () => null }),
  },
});
const disabled = createResponseWorkflow(database, { channel, pageId, appId });
const app = buildApp({
  pingDatabase: database.ping,
  logLevel: "silent",
  inbox,
  responses: workflow,
  staff: {
    origin,
    auth: createAuth(database.db, {
      APP_ORIGIN: origin,
      AUTH_SECRET: "synthetic-response-smoke-auth-secret",
    }),
    merchants: createMerchantAccess(database.db),
  },
});
let sequence = 0;
async function receipt(
  customerId: string,
  text = "Synthetic customer request",
  sentAt = new Date(),
) {
  await inbox.receive(
    [{ pageId, customerId, messageId: `${run}-${++sequence}`, text, sentAt, attachmentCount: 0 }],
    appId,
  );
}
async function drain() {
  while (await inbox.processNext()) {}
}
async function conversation(customerId: string) {
  const row = (
    await database.pool.query(
      "select id from conversations where page_connection_id=$1 and customer_id=$2",
      [connectionId, customerId],
    )
  ).rows[0];
  assert(row);
  return String(row.id);
}
async function age(id: string) {
  await database.pool.query(
    "update conversations set pending_since=now()-interval '4 seconds',last_received_at=now()-interval '4 seconds' where id=$1",
    [id],
  );
}
async function readyAi(id: string, merchantId: string, userId: string) {
  let c = await workflow.control(merchantId, id, userId);
  c = await workflow.changeControl(merchantId, id, userId, {
    operation: "takeover",
    controlRevision: c.controlRevision,
  });
  await workflow.changeControl(merchantId, id, userId, {
    operation: "handback",
    controlRevision: c.controlRevision,
  });
  await age(id);
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
let connectionId = "";
try {
  for (const label of ["owner", "other"]) {
    owners.push(
      await provisionStaff(database.db, {
        name: `Synthetic ${label}`,
        email: `${label}-${run}@example.invalid`,
        password,
        merchantName: `Response smoke ${label}`,
      }),
    );
  }
  const [a, b] = owners;
  assert(a && b);
  const staff = await provisionStaff(database.db, {
    name: "Synthetic staff",
    email: `staff-${run}@example.invalid`,
    password,
    merchantId: a.merchantId,
  });
  owners.push(staff);
  const connection = await connectPage(database.db, {
    merchantId: a.merchantId,
    ownerUserId: a.userId,
    pageId,
    pageName: "Synthetic Response Page",
    appId,
  });
  connectionId = connection.id;
  await receipt("manual");
  await drain();
  const id = await conversation("manual");
  await assert.rejects(
    () => workflow.control(b.merchantId, id, b.userId),
    (e: unknown) => e instanceof ResponseControlError && e.reason === "not_found",
  );
  let c = await workflow.control(a.merchantId, id, a.userId);
  c = await workflow.changeControl(a.merchantId, id, a.userId, {
    operation: "takeover",
    controlRevision: c.controlRevision,
  });
  await assert.rejects(
    () =>
      workflow.changeControl(a.merchantId, id, staff.userId, {
        operation: "takeover",
        controlRevision: c.controlRevision,
      }),
    /not_assignee/,
  );
  const input = {
    actionId: crypto.randomUUID(),
    text: "Synthetic staff reply",
    contextRevision: c.contextRevision,
    controlRevision: c.controlRevision,
  };
  assert.equal((await workflow.sendStaff(a.merchantId, id, a.userId, input)).status, "accepted");
  // Repair a legacy partially recorded acceptance when replaying its action.
  await database.pool.query(
    "update conversations set handled_revision=0,response_status='preparing' where id=$1",
    [id],
  );
  assert.equal((await workflow.sendStaff(a.merchantId, id, a.userId, input)).status, "accepted");
  assert.equal(
    Number(
      (await database.pool.query("select handled_revision from conversations where id=$1", [id]))
        .rows[0].handled_revision,
    ),
    input.contextRevision,
  );
  assert.equal((await workflow.control(a.merchantId, id, a.userId)).status, "staff_replied");
  const initialTimeline = timelinePageSchema.parse(await inbox.timeline(a.merchantId, id));
  assert.equal(initialTimeline.items.length, 2);
  assert.equal(initialTimeline.items[0]?.author, "staff");
  assert.equal(initialTimeline.items[0]?.status, "accepted");
  assert.equal(initialTimeline.items[1]?.author, "customer");
  const assigned = conversationListSchema.parse(
    await inbox.list(a.merchantId, 0, { filter: "mine", userId: a.userId }),
  );
  assert.equal(assigned.items[0]?.assignedToMe, true);
  assert.equal(assigned.items[0]?.previewAuthor, "staff");
  assert.equal(
    (await inbox.list(a.merchantId, 0, { filter: "mine", userId: staff.userId })).items.length,
    0,
  );
  assert.equal(
    (await inbox.list(a.merchantId, 0, { filter: "needs_staff", userId: a.userId })).items.length,
    0,
  );
  assert.equal(sends, 1, "Retry same action must not send twice");
  await assert.rejects(
    () => workflow.sendStaff(a.merchantId, id, a.userId, { ...input, text: "changed" }),
    /action_conflict/,
  );
  const revision = c.contextRevision;
  await receipt("manual", "Correction before worker assignment");
  c = await workflow.control(a.merchantId, id, a.userId);
  assert(c.contextRevision > revision, "Receipt invalidates before assignment");
  const pendingTimeline = timelinePageSchema.parse(await inbox.timeline(a.merchantId, id));
  assert.equal(pendingTimeline.contextRevision, revision);
  assert.equal(
    (await inbox.list(a.merchantId, 0, { filter: "needs_staff", userId: a.userId })).items[0]?.id,
    id,
  );
  await assert.rejects(
    () =>
      workflow.sendStaff(a.merchantId, id, a.userId, { ...input, actionId: crypto.randomUUID() }),
    /stale/,
  );
  await drain();
  // Duplicate receipt does not invalidate a draft.
  const before = c.contextRevision;
  await inbox.receive(
    [
      {
        pageId,
        customerId: "manual",
        messageId: `${run}-${sequence}`,
        text: "duplicate",
        sentAt: new Date(),
        attachmentCount: 0,
      },
    ],
    appId,
  );
  assert.equal((await workflow.control(a.merchantId, id, a.userId)).contextRevision, before);
  await database.pool.query(
    "update conversations set last_message_at=now()-interval '24 hours' where id=$1",
    [id],
  );
  await assert.rejects(
    () =>
      workflow.sendStaff(a.merchantId, id, a.userId, {
        ...input,
        actionId: crypto.randomUUID(),
        contextRevision: c.contextRevision,
      }),
    /window_closed/,
  );
  await database.pool.query(
    "update conversations set last_message_at=now()+interval '1 minute' where id=$1",
    [id],
  );
  assert.equal((await workflow.control(a.merchantId, id, a.userId)).windowOpen, false);
  await database.pool.query("update conversations set last_message_at=now() where id=$1", [id]);
  // The window can expire while committing the durable pre-send marker.
  c = await workflow.control(a.merchantId, id, a.userId);
  const eligibilityTime = Date.now();
  let timeReads = 0;
  const boundaryWorkflow = createResponseWorkflow(database, {
    channel,
    pageId,
    appId,
    now: () => (++timeReads <= 2 ? eligibilityTime : eligibilityTime + 86400000),
  });
  const boundaryAction = crypto.randomUUID();
  const beforeBoundary = sends;
  await assert.rejects(
    () =>
      boundaryWorkflow.sendStaff(a.merchantId, id, a.userId, {
        ...input,
        actionId: boundaryAction,
        contextRevision: c.contextRevision,
      }),
    /window_closed/,
  );
  assert.equal(sends, beforeBoundary);
  assert.equal(
    (await database.pool.query("select status from outbound_actions where id=$1", [boundaryAction]))
      .rows[0].status,
    "rejected",
  );
  // The send result and handled watermark must commit atomically. Force the
  // second write to fail after a synthetic provider acceptance and inspect it.
  c = await workflow.control(a.merchantId, id, a.userId);
  const failedFinalizeId = crypto.randomUUID();
  const triggerName = `response_smoke_${run.replaceAll("-", "")}`;
  await database.pool.query(
    `create function ${triggerName}() returns trigger language plpgsql as $$ begin raise exception 'Synthetic result finalization failure'; end; $$`,
  );
  await database.pool.query(
    `create trigger ${triggerName} before update on conversations for each row when (new.id='${id}'::uuid and new.response_status='staff_replied') execute function ${triggerName}()`,
  );
  const watermarkBefore = (
    await database.pool.query("select handled_revision from conversations where id=$1", [id])
  ).rows[0].handled_revision;
  try {
    await assert.rejects(
      () =>
        workflow.sendStaff(a.merchantId, id, a.userId, {
          ...input,
          actionId: failedFinalizeId,
          contextRevision: c.contextRevision,
          controlRevision: c.controlRevision,
        }),
      /Synthetic result finalization failure/,
    );
    assert.equal(
      (
        await database.pool.query("select status from outbound_actions where id=$1", [
          failedFinalizeId,
        ])
      ).rows[0].status,
      "sending",
    );
    assert.equal(
      (await database.pool.query("select handled_revision from conversations where id=$1", [id]))
        .rows[0].handled_revision,
      watermarkBefore,
    );
  } finally {
    await database.pool.query(`drop trigger ${triggerName} on conversations`);
    await database.pool.query(`drop function ${triggerName}()`);
  }
  await workflow.reconcile(a.merchantId, id, a.userId, {
    actionId: failedFinalizeId,
    status: "accepted",
    providerMessageId: "synthetic-manually-verified-receipt",
  });
  // A send linearized first holds the fence; takeover waits and wins afterward.
  const entered = deferred<void>(),
    release = deferred<unknown>();
  sender = async () => {
    entered.resolve();
    return release.promise;
  };
  const slowWorkflow = createResponseWorkflow(database, {
    channel,
    pageId,
    appId,
    sendTimeoutMs: 1000,
  });
  c = await workflow.control(a.merchantId, id, a.userId);
  const sending = slowWorkflow.sendStaff(a.merchantId, id, a.userId, {
    ...input,
    actionId: crypto.randomUUID(),
    contextRevision: c.contextRevision,
    controlRevision: c.controlRevision,
  });
  await entered.promise;
  let takeoverFinished = false;
  const takeover = workflow
    .changeControl(a.merchantId, id, a.userId, {
      operation: "takeover",
      controlRevision: c.controlRevision,
    })
    .then((v) => {
      takeoverFinished = true;
      return v;
    });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(takeoverFinished, false);
  release.resolve({ status: "accepted", providerMessageId: "synthetic-slow" });
  assert.equal((await sending).status, "accepted");
  await takeover;
  sender = async () => ({ status: "accepted", providerMessageId: `synthetic-${++sends}` });
  // Concurrent workers claim a single preparation; a takeover cancels late output.
  await receipt("agent");
  await drain();
  const agentId = await conversation("agent");
  await readyAi(agentId, a.merchantId, a.userId);
  const modelEntered = deferred<void>(),
    modelRelease = deferred<unknown>();
  complete = async () => {
    modelCalls++;
    modelEntered.resolve();
    return modelRelease.promise;
  };
  const first = workflow.processNext();
  await modelEntered.promise;
  assert.equal(await workflow.processNext(), null);
  c = await workflow.control(a.merchantId, agentId, a.userId);
  await workflow.changeControl(a.merchantId, agentId, a.userId, {
    operation: "takeover",
    controlRevision: c.controlRevision,
  });
  const sendsBefore = sends;
  modelRelease.resolve({
    kind: "final",
    proposal: { kind: "clarify", text: "Late answer", missing: "product" },
  });
  await first;
  assert.equal(sends, sendsBefore);
  assert.equal((await workflow.control(a.merchantId, agentId, a.userId)).mode, "human");
  // Release gate prevents model use even when the conversation is handed back.
  c = await workflow.control(a.merchantId, agentId, a.userId);
  await workflow.changeControl(a.merchantId, agentId, a.userId, {
    operation: "handback",
    controlRevision: c.controlRevision,
  });
  await age(agentId);
  const callsBefore = modelCalls;
  assert.equal(await disabled.processNext(), null);
  assert.equal(modelCalls, callsBefore);
  complete = async () => {
    modelCalls++;
    return {
      kind: "final",
      proposal: {
        kind: "handoff",
        reason: "order_intent",
        text: "Staff will help with the order.",
      },
    };
  };
  assert.equal((await workflow.processNext())?.status, "accepted");
  assert.equal((await workflow.control(a.merchantId, agentId, a.userId)).mode, "human");
  const handoffSends = sends;
  await receipt("agent", "Another customer message");
  await drain();
  await age(agentId);
  assert.equal(await workflow.processNext(), null);
  assert.equal(sends, handoffSends, "Handoff explanation only once until handback");
  // The 3-second quiet wait applies after explicit handback without changing
  // the provider timestamp or renewing the Messenger window.
  await receipt("grouping");
  await drain();
  const groupingId = await conversation("grouping");
  let grouping = await workflow.control(a.merchantId, groupingId, a.userId);
  grouping = await workflow.changeControl(a.merchantId, groupingId, a.userId, {
    operation: "takeover",
    controlRevision: grouping.controlRevision,
  });
  await workflow.changeControl(a.merchantId, groupingId, a.userId, {
    operation: "handback",
    controlRevision: grouping.controlRevision,
  });
  assert.equal(await workflow.processNext(), null);
  await age(groupingId);
  assert.equal((await workflow.processNext())?.status, "accepted");
  // A new receipt supersedes active preparation even before its assignment.
  await receipt("correction");
  await drain();
  const correctionId = await conversation("correction");
  await readyAi(correctionId, a.merchantId, a.userId);
  const correctionEntered = deferred<void>(),
    correctionRelease = deferred<unknown>();
  complete = async () => {
    correctionEntered.resolve();
    return correctionRelease.promise;
  };
  const correctionRun = workflow.processNext();
  await correctionEntered.promise;
  const beforeCorrection = sends;
  await receipt("correction", "Latest correction, still pending assignment");
  correctionRelease.resolve({
    kind: "final",
    proposal: { kind: "clarify", text: "Discard old reply", missing: "product" },
  });
  await correctionRun;
  assert.equal(sends, beforeCorrection);
  await drain();
  await age(correctionId);
  complete = async () => ({
    kind: "final",
    proposal: { kind: "handoff", reason: "unsupported_request", text: "Synthetic staff handoff" },
  });
  assert.equal((await workflow.processNext())?.status, "accepted");
  // Recover an abandoned preparation without rerunning its model.
  await receipt("interrupted");
  await drain();
  const interruptedId = await conversation("interrupted");
  await readyAi(interruptedId, a.merchantId, a.userId);
  const interrupted = await workflow.control(a.merchantId, interruptedId, a.userId);
  await database.pool.query(
    "insert into response_runs(conversation_id,context_revision,control_revision,status,deadline_at) values($1,$2,$3,'preparing',now()-interval '1 second')",
    [interruptedId, interrupted.contextRevision, interrupted.controlRevision],
  );
  const beforeRecovery = modelCalls;
  await workflow.processNext();
  assert.equal(modelCalls, beforeRecovery);
  assert.equal(
    (await workflow.control(a.merchantId, interruptedId, a.userId)).status,
    "interrupted_run",
  );
  // An obsolete interrupted run cannot undo a newer explicit handback.
  await receipt("stale-recovery");
  await drain();
  const staleRecoveryId = await conversation("stale-recovery");
  await readyAi(staleRecoveryId, a.merchantId, a.userId);
  let staleRecovery = await workflow.control(a.merchantId, staleRecoveryId, a.userId);
  const obsoleteRun = crypto.randomUUID();
  await database.pool.query(
    "insert into response_runs(id,conversation_id,context_revision,control_revision,status,deadline_at) values($1,$2,$3,$4,'preparing',now()-interval '1 second')",
    [obsoleteRun, staleRecoveryId, staleRecovery.contextRevision, staleRecovery.controlRevision],
  );
  staleRecovery = await workflow.changeControl(a.merchantId, staleRecoveryId, a.userId, {
    operation: "takeover",
    controlRevision: staleRecovery.controlRevision,
  });
  staleRecovery = await workflow.changeControl(a.merchantId, staleRecoveryId, a.userId, {
    operation: "handback",
    controlRevision: staleRecovery.controlRevision,
  });
  await age(staleRecoveryId);
  await workflow.processNext();
  const afterStaleRecovery = await workflow.control(a.merchantId, staleRecoveryId, a.userId);
  assert.equal(afterStaleRecovery.mode, "ai");
  assert.equal(afterStaleRecovery.controlRevision, staleRecovery.controlRevision);
  assert.equal(
    (await database.pool.query("select reason from response_runs where id=$1", [obsoleteRun]))
      .rows[0].reason,
    "superseded",
  );
  complete = async () => ({
    kind: "final",
    proposal: { kind: "handoff", reason: "unsupported_request", text: "Synthetic current handoff" },
  });
  assert.equal((await workflow.processNext())?.status, "accepted");
  // Shutdown can happen during database admission, before a listener exists.
  await receipt("admission-shutdown");
  await drain();
  const shutdownId = await conversation("admission-shutdown");
  await readyAi(shutdownId, a.merchantId, a.userId);
  const shutdown = new AbortController();
  let shutdownModelCalls = 0;
  const shutdownWorkflow = createResponseWorkflow(database, {
    channel,
    pageId,
    appId,
    now: () => {
      shutdown.abort();
      return Date.now();
    },
    automation: {
      released: true,
      modelFor: () => ({
        complete: async () => {
          shutdownModelCalls++;
          throw new Error("No model call during shutdown");
        },
      }),
      catalogFor: () => ({ search: async () => [], getProduct: async () => null }),
    },
  });
  await shutdownWorkflow.processNext(shutdown.signal);
  assert.equal(shutdownModelCalls, 0);
  assert.equal((await workflow.control(a.merchantId, shutdownId, a.userId)).mode, "human");
  // A final authoritative reread can invalidate an otherwise grounded answer.
  await receipt("stock");
  await drain();
  const stockId = await conversation("stock");
  await readyAi(stockId, a.merchantId, a.userId);
  let step = 0,
    reads = 0;
  const stockModel: ResponseModel = {
    complete: async () =>
      ++step === 1
        ? { kind: "tool", name: "getReadyStockProduct", arguments: { productId: "tee" } }
        : {
            kind: "final",
            proposal: {
              kind: "answer",
              text: "Synthetic stale price",
              claims: [
                {
                  productId: "tee",
                  variantId: "black-m",
                  currency: "BDT",
                  priceMinor: 50000,
                  availableStock: 2,
                },
              ],
            },
          },
  };
  const stockWorkflow = createResponseWorkflow(database, {
    channel,
    pageId,
    appId,
    automation: {
      released: true,
      modelFor: () => stockModel,
      catalogFor: () => ({
        search: async () => [],
        getProduct: async () => ({
          id: "tee",
          name: "Synthetic tee",
          sellingMode: "ready_stock",
          currency: "BDT",
          variants: [
            {
              id: "black-m",
              color: "black",
              size: "M",
              priceMinor: ++reads === 1 ? 50000 : 60000,
              availableStock: 2,
            },
          ],
        }),
      }),
    },
  });
  assert.equal((await stockWorkflow.processNext())?.status, "accepted");
  assert.equal((await workflow.control(a.merchantId, stockId, a.userId)).status, "staff_handoff");
  const stockRun = (
    await database.pool.query("select proposal from response_runs where conversation_id=$1", [
      stockId,
    ])
  ).rows[0];
  assert.equal(JSON.parse(stockRun.proposal).kind, "handoff");
  // Unsupported attachments go directly to staff without paid interpretation.
  await inbox.receive(
    [
      {
        pageId,
        customerId: "attachment",
        messageId: `${run}-${++sequence}`,
        text: null,
        sentAt: new Date(),
        attachmentCount: 1,
      },
    ],
    appId,
  );
  await drain();
  const attachmentId = await conversation("attachment");
  await readyAi(attachmentId, a.merchantId, a.userId);
  complete = async () => {
    throw new Error("Attachment must not reach model");
  };
  assert.equal((await workflow.processNext())?.status, "accepted");
  const attachmentRun = (
    await database.pool.query("select proposal from response_runs where conversation_id=$1", [
      attachmentId,
    ])
  ).rows[0];
  assert.equal(JSON.parse(attachmentRun.proposal).reason, "unsupported_request");
  // A crash after a durable provider acceptance must finish its run without a
  // second external send or an unnecessary staff takeover.
  await receipt("accepted-recovery");
  await drain();
  const acceptedId = await conversation("accepted-recovery");
  await readyAi(acceptedId, a.merchantId, a.userId);
  const accepted = await workflow.control(a.merchantId, acceptedId, a.userId);
  const recoveryRun = crypto.randomUUID();
  await database.pool.query(
    "insert into response_runs(id,conversation_id,context_revision,control_revision,status,proposal,deadline_at) values($1,$2,$3,$4,'ready',$5,now()+interval '10 seconds')",
    [
      recoveryRun,
      acceptedId,
      accepted.contextRevision,
      accepted.controlRevision,
      JSON.stringify({
        kind: "clarify",
        text: "Synthetic accepted clarification",
        missing: "product",
      }),
    ],
  );
  await database.pool.query(
    "update conversations set handled_revision=context_revision,pending_since=null where id=$1",
    [acceptedId],
  );
  await database.pool.query(
    "insert into outbound_actions(id,conversation_id,run_id,author,text,status,provider_message_id,context_revision,control_revision) values($1,$2,$1,'agent',$3,'accepted',$4,$5,$6)",
    [
      recoveryRun,
      acceptedId,
      "Synthetic accepted clarification",
      "synthetic-provider-receipt",
      accepted.contextRevision,
      accepted.controlRevision,
    ],
  );
  const beforeAcceptedRecovery = sends;
  await workflow.processNext();
  assert.equal(sends, beforeAcceptedRecovery);
  assert.equal((await workflow.control(a.merchantId, acceptedId, a.userId)).mode, "ai");
  assert.equal(
    (await workflow.control(a.merchantId, acceptedId, a.userId)).status,
    "agent_replied",
  );
  assert.equal(
    (await database.pool.query("select status from response_runs where id=$1", [recoveryRun]))
      .rows[0].status,
    "completed",
  );
  // Stable mixed-source pagination retains microsecond precision. New receipts
  // after page one cannot shift an anchored cursor into duplicate older rows.
  await receipt("timeline-pages");
  await drain();
  const pagedId = await conversation("timeline-pages");
  for (let i = 0; i < 55; i++)
    await database.pool.query(
      "insert into outbound_actions(id,conversation_id,author,text,status,provider_message_id,context_revision,control_revision,created_at) select $1,id,'staff',$2,'accepted',$3,context_revision,control_revision,'2026-01-01T00:00:00.123456Z'::timestamptz from conversations where id=$4",
      [crypto.randomUUID(), `Synthetic paged reply ${i}`, `synthetic-page-receipt-${i}`, pagedId],
    );
  const latestPage = timelinePageSchema.parse(await inbox.timeline(a.merchantId, pagedId));
  assert.equal(latestPage.items.length, 50);
  assert(latestPage.nextCursor);
  const decoded = timelineQuerySchema.parse({ cursor: latestPage.nextCursor }).cursor;
  assert(decoded);
  assert(decoded.at.endsWith("123456Z"));
  await receipt("timeline-pages", "A newly accepted message after pagination");
  await drain();
  const olderPage = timelinePageSchema.parse(await inbox.timeline(a.merchantId, pagedId, decoded));
  assert.equal(olderPage.items.length, 6);
  assert.equal(olderPage.nextCursor, null);
  assert.equal(
    new Set([...latestPage.items, ...olderPage.items].map((item) => `${item.kind}:${item.id}`))
      .size,
    56,
  );
  assert.equal(await inbox.timeline(b.merchantId, pagedId), null);
  assert.equal(await inbox.conversation(b.merchantId, pagedId, b.userId), null);
  // Uncertain send is durable and never replayed, including after a new instance.
  await receipt("uncertain");
  await drain();
  const uncertainId = await conversation("uncertain");
  let u = await workflow.control(a.merchantId, uncertainId, a.userId);
  u = await workflow.changeControl(a.merchantId, uncertainId, a.userId, {
    operation: "takeover",
    controlRevision: u.controlRevision,
  });
  sender = async () => new Promise(() => {});
  const uncertainInput = {
    actionId: crypto.randomUUID(),
    text: "Synthetic uncertain reply",
    contextRevision: u.contextRevision,
    controlRevision: u.controlRevision,
  };
  assert.equal(
    (await workflow.sendStaff(a.merchantId, uncertainId, a.userId, uncertainInput)).status,
    "uncertain",
  );
  const restarted = createResponseWorkflow(database, { channel, pageId, appId });
  assert.equal(
    (await restarted.sendStaff(a.merchantId, uncertainId, a.userId, uncertainInput)).status,
    "uncertain",
  );
  u = await workflow.control(a.merchantId, uncertainId, a.userId);
  await assert.rejects(
    () =>
      workflow.changeControl(a.merchantId, uncertainId, a.userId, {
        operation: "handback",
        controlRevision: u.controlRevision,
      }),
    /uncertain_send/,
  );
  await assert.rejects(
    () =>
      workflow.sendStaff(a.merchantId, uncertainId, a.userId, {
        ...uncertainInput,
        actionId: crypto.randomUUID(),
        controlRevision: u.controlRevision,
      }),
    /uncertain_send/,
  );
  await assert.rejects(
    () =>
      workflow.reconcile(a.merchantId, uncertainId, staff.userId, {
        actionId: uncertainInput.actionId,
        status: "rejected",
      }),
    /not_assignee/,
  );
  assert.equal(
    (
      await workflow.reconcile(a.merchantId, uncertainId, a.userId, {
        actionId: uncertainInput.actionId,
        status: "rejected",
      })
    ).status,
    "rejected",
  );
  assert.equal((await workflow.control(a.merchantId, uncertainId, a.userId)).mode, "human");
  // A persisted pre-send marker survives a crash and blocks a new action.
  await receipt("crash");
  await drain();
  const crashId = await conversation("crash");
  let crash = await workflow.control(a.merchantId, crashId, a.userId);
  crash = await workflow.changeControl(a.merchantId, crashId, a.userId, {
    operation: "takeover",
    controlRevision: crash.controlRevision,
  });
  const crashInput = {
    actionId: crypto.randomUUID(),
    text: "Synthetic interrupted reply",
    contextRevision: crash.contextRevision,
    controlRevision: crash.controlRevision,
  };
  await database.pool.query(
    "insert into outbound_actions(id,conversation_id,author,staff_id,text,status,context_revision,control_revision) values($1,$2,'staff',$3,$4,'sending',$5,$6)",
    [
      crashInput.actionId,
      crashId,
      a.userId,
      crashInput.text,
      crash.contextRevision,
      crash.controlRevision,
    ],
  );
  assert.equal(
    (await restarted.sendStaff(a.merchantId, crashId, a.userId, crashInput)).status,
    "uncertain",
  );
  // The HTTP mutation boundary requires a session, exact Origin, validated body,
  // and fresh membership; the model/client never chooses staff identity.
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    remoteAddress: "192.0.2.127",
    headers: { origin },
    payload: { email: `owner-${run}@example.invalid`, password },
  });
  assert.equal(login.statusCode, 200);
  const values = login.headers["set-cookie"];
  const cookie = (typeof values === "string" ? [values] : (values ?? []))
    .map((v) => v.split(";")[0])
    .join("; ");
  const url = `/api/merchants/${a.merchantId}/conversations/${id}/control`;
  assert.equal((await app.inject({ url })).statusCode, 401);
  assert.equal((await app.inject({ url, headers: { cookie } })).statusCode, 200);
  assert.equal(
    (
      await app.inject({
        url,
        method: "POST",
        headers: { cookie, origin: "https://untrusted.invalid" },
        payload: {},
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        url,
        method: "POST",
        headers: { cookie, origin },
        payload: { operation: "takeover", controlRevision: -1 },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({ url: url.replace(a.merchantId, b.merchantId), headers: { cookie } }))
      .statusCode,
    404,
  );
  // Controlled live-test composition has its own narrow authorization. The
  // global release gate remains closed, including other conversations on this Page.
  await receipt("controlled-test", "Old history excluded from controlled test");
  await receipt("outside-controlled-test", "Another customer must not reach the model");
  await drain();
  const testId = await conversation("controlled-test");
  const outsideId = await conversation("outside-controlled-test");
  await database.pool.query(
    "update inbound_messages set received_at=now()-interval '1 minute' where conversation_id=$1",
    [testId],
  );
  const testScope = {
    merchantId: a.merchantId,
    conversationId: testId,
    startsAt: new Date(Date.now() - 5000).toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  let testNow = Date.now();
  let testCalls = 0,
    testSends = 0;
  let expireDuringModel = false;
  const testWorkflow = createResponseWorkflow(database, {
    pageId,
    appId,
    controlledTest: testScope,
    now: () => testNow,
    channel: {
      async send() {
        testSends++;
        return { status: "accepted", providerMessageId: `controlled-${testSends}` };
      },
    },
    automation: {
      released: false,
      modelFor: () => ({
        async complete(input) {
          testCalls++;
          assert(!input.messages.some((m) => m.text.includes("Old history")));
          assert(input.messages.some((m) => m.text.includes("Fresh test")));
          if (expireDuringModel) testNow = Date.parse(testScope.expiresAt);
          return {
            kind: "final",
            proposal: { kind: "clarify", missing: "product", text: "Which shirt?" },
          };
        },
      }),
      catalogFor: () => ({ search: async () => [], getProduct: async () => null }),
    },
  });
  await readyAi(testId, a.merchantId, a.userId);
  await readyAi(outsideId, a.merchantId, a.userId);
  assert.equal(
    (await testWorkflow.control(a.merchantId, testId, a.userId)).automationReleased,
    true,
  );
  assert.equal(
    (await testWorkflow.control(a.merchantId, outsideId, a.userId)).automationReleased,
    false,
  );
  assert.equal((await disabled.control(a.merchantId, testId, a.userId)).automationReleased, false);
  assert.equal(
    await testWorkflow.processNext(),
    null,
    "Old receipts cannot start a controlled test",
  );
  assert.equal(testCalls, 0);
  await receipt("controlled-test", "Fresh test question");
  await receipt("outside-controlled-test", "Unrelated pending receipt");
  assert.equal(await inbox.processNext({ merchantId: b.merchantId, conversationId: testId }), null);
  const scopedReceipt = await inbox.processNext(testScope);
  assert.equal(scopedReceipt?.conversationId, testId);
  assert.equal(await inbox.processNext(testScope), null);
  const untouched = await database.pool.query(
    "select id from inbound_messages where customer_id='outside-controlled-test' and page_connection_id=$1 and conversation_id is null",
    [connectionId],
  );
  assert.equal(
    untouched.rowCount,
    1,
    "Scoped assignment must leave another customer's receipt pending",
  );
  await drain();
  await age(testId);
  testNow = Date.now() + 100;
  await testWorkflow.processNext();
  assert.equal(testCalls, 1);
  assert.equal(testSends, 1);
  assert.equal(await testWorkflow.processNext(), null);

  // Greeting -> catalog browsing is a valid durable conversation, rather than
  // two repeated missing-product clarifications followed by a staff handoff.
  await receipt("greeting-browse", "hello");
  await drain();
  const browsingId = await conversation("greeting-browse");
  await readyAi(browsingId, a.merchantId, a.userId);
  let phase: "greeting" | "browse" | "exhausted" = "greeting";
  const operationEvents: unknown[] = [];
  const browsing = createResponseWorkflow(database, {
    channel: {
      async send() {
        return { status: "accepted", providerMessageId: `browsing-${crypto.randomUUID()}` };
      },
    },
    pageId,
    appId,
    onEvent: (event) => operationEvents.push(event),
    controlledTest: {
      ...testScope,
      conversationId: browsingId,
      startsAt: new Date(Date.now() - 60000).toISOString(),
    },
    automation: {
      released: false,
      modelFor: () => ({
        async complete(input) {
          if (phase === "exhausted") throw new ModelBudgetError("exhausted");
          if (phase === "greeting")
            return { kind: "final", proposal: { kind: "greeting", text: "Hello" } };
          if (!input.exchanges.length)
            return {
              kind: "tool",
              name: "searchReadyStockProducts",
              arguments: { query: "t-shirt" },
            };
          return {
            kind: "final",
            proposal: {
              kind: "catalog",
              text: "unsafe prose must not be sent",
              productIds: ["synthetic-shirt"],
            },
          };
        },
      }),
      catalogFor: () => ({
        search: async () => [{ id: "synthetic-shirt", name: "Synthetic T-Shirt" }],
        getProduct: async () => null,
      }),
    },
  });
  await browsing.processNext();
  assert.equal((await browsing.control(a.merchantId, browsingId, a.userId)).mode, "ai");
  phase = "browse";
  await receipt("greeting-browse", "what you have?");
  await drain();
  await age(browsingId);
  await browsing.processNext();
  const browseState = await browsing.control(a.merchantId, browsingId, a.userId);
  assert.equal(browseState.mode, "ai", "Catalog browsing must not hand off after greeting");
  assert(
    browseState.actions.some(
      (action) => action.text.includes("Synthetic T-Shirt") && action.status === "accepted",
    ),
  );
  assert(browseState.actions.every((action) => !action.text.includes("unsafe prose")));
  phase = "exhausted";
  await receipt("greeting-browse", "M size price?");
  await drain();
  await age(browsingId);
  await browsing.processNext();
  const exhausted = await database.pool.query(
    "select reason,proposal::jsonb->>'reason' proposal_reason from response_runs where conversation_id=$1 order by started_at desc limit 1",
    [browsingId],
  );
  assert.equal(exhausted.rows[0]?.reason, "budget_exhausted");
  assert.equal(exhausted.rows[0]?.proposal_reason, "budget_exhausted");
  assert.equal((await browsing.control(a.merchantId, browsingId, a.userId)).mode, "human");
  assert(
    operationEvents.some(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "operation" in event &&
        event.operation === "catalog",
    ),
  );
  assert(!JSON.stringify(operationEvents).includes("what you have?"));

  // Diagnostic sinks cannot change a verified send into a handoff. Their failures
  // are observations, while provider and database outcomes remain authoritative.
  await receipt("throwing-observer", "Synthetic greeting");
  await drain();
  const observerId = await conversation("throwing-observer");
  await readyAi(observerId, a.merchantId, a.userId);
  const observerWorkflow = createResponseWorkflow(database, {
    channel: {
      async send() {
        return { status: "accepted", providerMessageId: "synthetic-observer-receipt" };
      },
    },
    pageId,
    appId,
    controlledTest: {
      ...testScope,
      conversationId: observerId,
      startsAt: new Date(Date.now() - 60000).toISOString(),
    },
    onEvent: () => {
      throw Error("Synthetic observer fault");
    },
    automation: {
      released: false,
      modelFor: () => ({
        async complete() {
          return { kind: "final", proposal: { kind: "greeting", text: "discard" } };
        },
      }),
      catalogFor: () => ({ search: async () => [], getProduct: async () => null }),
    },
  });
  await observerWorkflow.processNext();
  assert.equal((await observerWorkflow.control(a.merchantId, observerId, a.userId)).mode, "ai");

  // Force failure of the classified-reason write itself. It must escape as the
  // original infrastructure fault, never become a model_unavailable send.
  await receipt("reason-persistence-fault", "Synthetic product request");
  await drain();
  const faultId = await conversation("reason-persistence-fault");
  await readyAi(faultId, a.merchantId, a.userId);
  const faultWorkflow = createResponseWorkflow(database, {
    channel: {
      async send() {
        throw Error("Persistence fault must prevent sending");
      },
    },
    pageId,
    appId,
    controlledTest: {
      ...testScope,
      conversationId: faultId,
      startsAt: new Date(Date.now() - 60000).toISOString(),
    },
    automation: {
      released: false,
      modelFor: () => ({
        async complete() {
          throw new ModelBudgetError("exhausted");
        },
      }),
      catalogFor: () => ({ search: async () => [], getProduct: async () => null }),
    },
  });
  const faultName = `smoke_reason_${run.replaceAll("-", "")}`;
  try {
    await database.pool.query(
      `create function "${faultName}"() returns trigger language plpgsql as $$begin raise exception using errcode='23514', message='Synthetic reason persistence fault'; end$$`,
    );
    await database.pool.query(
      `create trigger "${faultName}" before update on response_runs for each row when (NEW.conversation_id='${faultId}'::uuid and NEW.reason='budget_exhausted') execute function "${faultName}"()`,
    );
    await assert.rejects(
      () => faultWorkflow.processNext(),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "23514",
    );
    assert.equal(
      (
        await database.pool.query("select id from outbound_actions where conversation_id=$1", [
          faultId,
        ])
      ).rowCount,
      0,
    );
  } finally {
    await database.pool.query(`drop trigger if exists "${faultName}" on response_runs`);
    await database.pool.query(`drop function if exists "${faultName}"()`);
  }
  assert.equal(testCalls, 1, "The other customer's pending turn must remain untouched");
  const wrongMerchant = createResponseWorkflow(database, {
    pageId,
    appId,
    controlledTest: { ...testScope, merchantId: b.merchantId },
    channel,
    automation: {
      released: false,
      modelFor: () => {
        throw Error("Cross-merchant model access");
      },
      catalogFor: () => {
        throw Error("Cross-merchant catalog access");
      },
    },
  });
  assert.equal(await wrongMerchant.processNext(), null);
  await receipt("controlled-test", "Fresh test correction");
  await drain();
  await age(testId);
  testNow = Date.now() + 100;
  expireDuringModel = true;
  await testWorkflow.processNext();
  assert.equal(testCalls, 2);
  assert.equal(testSends, 1, "Expiry during inference must prevent sending");
  assert.equal(
    (await testWorkflow.control(a.merchantId, testId, a.userId)).automationReleased,
    false,
  );
  assert.equal(await testWorkflow.processNext(), null);

  await database.pool.query(
    "delete from merchant_memberships where merchant_id=$1 and user_id=$2",
    [a.merchantId, a.userId],
  );
  assert.equal((await app.inject({ url, headers: { cookie } })).statusCode, 404);
  await assert.rejects(() => workflow.sendStaff(a.merchantId, id, a.userId, input), /not_found/);
  console.info(
    "Response smoke passed: receipt invalidation, duplicate protection, assignment/access/origin isolation, window guards, concurrent claims, takeover fence, late-output discard, durable uncertainty/restart, one-time handoff, closed model release gate and scoped/expiring controlled-test dispatch. No live sends or model calls.",
  );
} finally {
  try {
    for (const owner of owners) {
      await database.pool.query("delete from auth_user where id=$1", [owner.userId]);
      await database.pool.query("delete from merchants where id=$1", [owner.merchantId]);
    }
    await database.pool.query("delete from auth_rate_limit where key like '192.0.2.127%'");
  } finally {
    await Promise.allSettled([app.close(), database.close()]);
  }
}
