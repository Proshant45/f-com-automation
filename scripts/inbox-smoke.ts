import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readEnvironment } from "@fcom/config";
import {
  conversationListSchema,
  messageListSchema,
  pageConnectionsSchema,
  timelinePageSchema,
} from "@fcom/contracts";
import { createDatabase } from "@fcom/db";
import { connectPage, createInbox } from "@fcom/inbox";
import { buildApp } from "../apps/api/src/app.ts";
import { createAuth } from "../apps/api/src/auth.ts";
import { createMerchantAccess } from "../apps/api/src/merchant-access.ts";
import { provisionStaff } from "../apps/api/src/provision-staff.ts";

// Only run against an isolated migrated test database with other workers stopped.
const database = createDatabase(readEnvironment().DATABASE_URL);
database.pool.on("error", () => console.error("Inbox smoke database connection error"));
const inbox = createInbox(database.db);
const origin = "http://localhost:5173";
const config = {
  META_APP_ID: "123456",
  META_APP_SECRET: "synthetic-app-secret-for-local-tests",
  META_WEBHOOK_VERIFY_TOKEN: "synthetic-verification-token-for-local-tests",
};
const app = buildApp({
  pingDatabase: database.ping,
  logLevel: "silent",
  inbox,
  messenger: { config, receive: inbox.receive },
  staff: {
    auth: createAuth(database.db, {
      APP_ORIGIN: origin,
      AUTH_SECRET: config.META_WEBHOOK_VERIFY_TOKEN,
    }),
    merchants: createMerchantAccess(database.db),
    origin,
  },
});
const run = crypto.randomUUID();
const owners: { userId: string; merchantId: string }[] = [];
const pageA = `smoke-a-${run}`;
const pageB = `smoke-b-${run}`;
const password = `synthetic-${run}`;
function event(
  pageId: string,
  mid: string,
  timestamp = 1700000000000,
  customer = "synthetic-customer",
) {
  return {
    id: pageId,
    messaging: [
      {
        sender: { id: customer },
        recipient: { id: pageId },
        timestamp,
        message: { mid, text: "সিন্থেটিক বার্তা <script>alert('test')</script>" },
      },
    ],
  };
}
async function deliver(entries: ReturnType<typeof event>[]) {
  const payload = JSON.stringify({ object: "page", entry: entries });
  return app.inject({
    method: "POST",
    url: "/api/webhooks/messenger",
    payload,
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": `sha256=${createHmac("sha256", config.META_APP_SECRET).update(payload).digest("hex")}`,
    },
  });
}
async function drainInNewProcess() {
  const worker = Bun.spawn([process.execPath, "apps/worker/src/index.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...Bun.env, LOG_LEVEL: "silent" },
    stdout: "ignore",
    stderr: "ignore",
  });
  let forcedStop = false;
  try {
    const deadline = Date.now() + 15000;
    while (true) {
      assert.equal(worker.exitCode, null, "Inbox worker exited before draining receipts");
      const pending = await database.pool.query(
        "select id from inbound_messages where conversation_id is null limit 1",
      );
      if (pending.rowCount === 0) break;
      assert(Date.now() < deadline, "Inbox worker timed out draining receipts");
      await Bun.sleep(100);
    }
  } finally {
    worker.kill("SIGTERM");
    const timeout = setTimeout(() => {
      forcedStop = true;
      worker.kill("SIGKILL");
    }, 5000);
    try {
      await worker.exited;
    } finally {
      clearTimeout(timeout);
    }
  }
  assert.equal(forcedStop, false, "Inbox worker did not shut down gracefully");
  assert.equal(worker.exitCode, 0, "Inbox worker failed during processing or shutdown");
}
try {
  for (const label of ["a", "b"])
    owners.push(
      await provisionStaff(database.db, {
        name: `Synthetic ${label}`,
        email: `${label}-${run}@example.invalid`,
        password,
        merchantName: `Inbox smoke ${label}`,
      }),
    );
  const [a, b] = owners;
  assert(a && b);
  const bindingA = {
    merchantId: a.merchantId,
    ownerUserId: a.userId,
    pageId: pageA,
    pageName: "Synthetic Page A",
    appId: config.META_APP_ID,
  };
  const connectionA = await connectPage(database.db, bindingA);
  const connectionB = await connectPage(database.db, {
    merchantId: b.merchantId,
    ownerUserId: b.userId,
    pageId: pageB,
    pageName: "Synthetic Page B",
    appId: config.META_APP_ID,
  });
  assert.deepEqual(await connectPage(database.db, bindingA), connectionA);
  await assert.rejects(
    () => connectPage(database.db, { ...bindingA, ownerUserId: b.userId }),
    /owner_required/,
  );
  await assert.rejects(
    () =>
      connectPage(database.db, { ...bindingA, merchantId: b.merchantId, ownerUserId: b.userId }),
    /page_already_bound/,
  );
  await assert.rejects(
    () => connectPage(database.db, { ...bindingA, appId: "another-app" }),
    /page_already_bound/,
  );

  const signIn = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    remoteAddress: "192.0.2.125",
    headers: { origin },
    payload: { email: `a-${run}@example.invalid`, password },
  });
  assert.equal(signIn.statusCode, 200);
  const cookies = signIn.headers["set-cookie"];
  const cookie = (typeof cookies === "string" ? [cookies] : (cookies ?? []))
    .map((value) => value.split(";")[0])
    .join("; ");
  const get = (path: string, merchant = a.merchantId) =>
    app.inject({ url: `/api/merchants/${merchant}/${path}`, headers: { cookie } });
  for (const resource of [
    "pages",
    "conversations",
    `conversations/${crypto.randomUUID()}/messages`,
    `conversations/${crypto.randomUUID()}/timeline`,
    `conversations/${crypto.randomUUID()}`,
  ]) {
    assert.equal((await app.inject(`/api/merchants/${a.merchantId}/${resource}`)).statusCode, 401);
    assert.equal((await get(resource, b.merchantId)).statusCode, 404);
  }
  assert.equal(pageConnectionsSchema.parse((await get("pages")).json()).length, 1);
  assert.equal((await get("conversations?offset=-1")).statusCode, 400);
  assert.equal((await get("conversations?filter=unknown")).statusCode, 400);
  assert.equal((await get("conversations/invalid/messages")).statusCode, 400);

  // A later unbound Page rolls back the entire batch, including earlier inserts.
  assert.equal(
    (await deliver([event(pageA, "rollback"), event(`unknown-${run}`, "unknown")])).statusCode,
    503,
  );
  assert.equal(
    (
      await database.pool.query("select id from inbound_messages where page_connection_id=$1", [
        connectionA.id,
      ])
    ).rowCount,
    0,
  );
  const batch = [
    event(pageA, "same-mid"),
    event(pageA, "newest", 1700000005000),
    event(pageB, "same-mid"),
  ];
  for (const response of await Promise.all([deliver(batch), deliver(batch)]))
    assert.equal(response.statusCode, 200);
  assert.equal(
    (
      await database.pool.query(
        "select id from inbound_messages where page_connection_id=any($1::uuid[])",
        [[connectionA.id, connectionB.id]],
      )
    ).rowCount,
    3,
  );
  assert.equal(
    conversationListSchema.parse((await get("conversations")).json()).items.length,
    0,
    "Delivery is durable before worker starts",
  );
  await drainInNewProcess();
  const list = conversationListSchema.parse((await get("conversations")).json());
  const conversation = list.items[0];
  assert(conversation);
  assert.equal(list.items.length, 1);
  assert.equal(conversation.lastMessageAt, new Date(1700000005000).toISOString());
  const response = await get(`conversations/${conversation.id}/messages`);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(messageListSchema.parse(response.json()).items.length, 2);
  const foreign = (await inbox.list(b.merchantId, 0)).items[0];
  assert(foreign);
  assert.equal((await get(`conversations/${foreign.id}/messages`)).statusCode, 404);
  assert.equal((await get(`conversations/${foreign.id}/timeline`)).statusCode, 404);
  assert.equal((await get(`conversations/${foreign.id}`)).statusCode, 404);
  assert.equal(
    (await get(`conversations/${conversation.id}/timeline?cursor=not-a-cursor`)).statusCode,
    400,
  );
  const detail = (await get(`conversations/${conversation.id}`)).json();
  assert.equal(detail.customerId, conversation.customerId);
  assert.equal(detail.previewAuthor, "customer");
  // Database constraint also rejects assigning a receipt to a different Page's conversation.
  await assert.rejects(() =>
    database.pool.query(
      "update inbound_messages set conversation_id=$1 where page_connection_id=$2",
      [foreign.id, connectionA.id],
    ),
  );

  // A rolled-back in-flight assignment stays pending and is recovered by a new process.
  assert.equal((await deliver([event(pageA, "restart", 1699999999000)])).statusCode, 200);
  const transaction = await database.pool.connect();
  try {
    await transaction.query("begin");
    await transaction.query(
      "update inbound_messages set conversation_id=$1 where page_connection_id=$2 and provider_message_id='restart'",
      [conversation.id, connectionA.id],
    );
    assert.equal(await inbox.processNext(), null, "Locked in-flight receipt is skipped");
    await transaction.query("rollback");
  } finally {
    transaction.release();
  }
  await drainInNewProcess();
  assert.equal(
    (await inbox.list(a.merchantId, 0)).items[0]?.lastMessageAt,
    conversation.lastMessageAt,
  );

  // Same conversation processed concurrently, plus pagination.
  const many = Array.from({ length: 55 }, (_, i) => event(pageA, `many-${i}`, 1700000010000 + i));
  assert.equal((await deliver(many)).statusCode, 200);
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (await inbox.processNext()) {}
    }),
  );
  const messages = await inbox.messages(a.merchantId, conversation.id, 0);
  assert(messages);
  assert.equal(messages.items.length, 50);
  assert.equal(messages.nextOffset, 50);
  assert.equal((await inbox.messages(a.merchantId, conversation.id, 50))?.items.length, 8);
  assert.equal((await inbox.list(a.merchantId, 0)).items.length, 1);
  assert.equal(await inbox.processNext(), null);
  assert.equal((await deliver(batch)).statusCode, 200);
  assert.equal(
    await inbox.processNext(),
    null,
    "Redelivery after processing cannot duplicate history",
  );
  const timeline = timelinePageSchema.parse(
    (await get(`conversations/${conversation.id}/timeline`)).json(),
  );
  assert.equal(timeline.items.length, 50);
  assert(timeline.nextCursor);
  const firstIds = new Set(timeline.items.map((item) => item.id));
  assert.equal(
    (await deliver([event(pageA, "after-timeline-cursor", Date.now())])).statusCode,
    200,
  );
  await drainInNewProcess();
  const olderTimeline = timelinePageSchema.parse(
    (await get(`conversations/${conversation.id}/timeline?cursor=${timeline.nextCursor}`)).json(),
  );
  assert.equal(olderTimeline.items.length, 8);
  assert.equal(olderTimeline.nextCursor, null);
  assert(olderTimeline.items.every((item) => !firstIds.has(item.id)));
  await database.pool.query("delete from merchant_memberships where user_id=$1", [a.userId]);
  assert.equal((await get("pages")).statusCode, 404);
  assert.equal((await get(`conversations/${conversation.id}/messages`)).statusCode, 404);
  assert.equal((await get(`conversations/${conversation.id}/timeline`)).statusCode, 404);
  console.info(
    "Inbox smoke passed: signed durable delivery, batch rollback, deduplication, worker restart/rollback recovery, concurrent conversation assignment, pagination, database constraints and merchant isolation/revocation.",
  );
} finally {
  try {
    for (const owner of owners) {
      await database.pool.query("delete from auth_user where id=$1", [owner.userId]);
      await database.pool.query("delete from merchants where id=$1", [owner.merchantId]);
    }
    await database.pool.query("delete from auth_rate_limit where key like '192.0.2.125%'");
  } finally {
    await Promise.allSettled([app.close(), database.close()]);
  }
}
