import {
  emitResponseRunEvent,
  failureHandoffText,
  handoffText,
  ModelExecutionError,
  productSchema,
  proposalSchema,
  type ReadyStockCatalog,
  type Response,
  type ResponseModel,
  type ResponseRunEvent,
  runCustomerResponse,
  type Turn,
  turnReadyAt,
} from "@fcom/agent/response";
import { controlCommandSchema, reconcileSendSchema, staffReplySchema } from "@fcom/contracts";
import type { createDatabase, DatabaseClient } from "@fcom/db";
import { z } from "zod";
import { AUTOMATION_RELEASE_READY } from "./release.ts";
import { type MessageChannel, type SendResult, sendOnce } from "./sending.ts";

export { createMessengerChannel } from "./sending.ts";

type Database = ReturnType<typeof createDatabase>;
type Client = DatabaseClient;
const conversationSchema = z.object({
  id: z.uuid(),
  page_connection_id: z.uuid(),
  customer_id: z.string(),
  merchant_id: z.uuid(),
  page_id: z.string(),
  app_id: z.string(),
  enabled: z.boolean(),
  mode: z.enum(["human", "ai"]),
  assignee_id: z.string().nullable(),
  assignee_name: z.string().nullable(),
  context_revision: z.coerce.number().int().nonnegative(),
  control_revision: z.number().int().nonnegative(),
  handled_revision: z.coerce.number().int().nonnegative(),
  last_message_at: z.date(),
  last_received_at: z.date(),
  pending_since: z.date().nullable(),
  response_status: z.string(),
});
type Conversation = z.infer<typeof conversationSchema>;
const actionSchema = z.object({
  id: z.uuid(),
  author: z.enum(["staff", "agent"]),
  staff_id: z.string().nullable(),
  text: z.string(),
  status: z.enum(["sending", "accepted", "rejected", "uncertain"]),
  context_revision: z.coerce.number(),
  control_revision: z.number(),
  created_at: z.date(),
});
const runSchema = z.object({
  id: z.uuid(),
  conversation_id: z.uuid(),
  context_revision: z.coerce.number(),
  control_revision: z.number(),
  status: z.enum(["preparing", "ready", "blocked", "completed"]),
  proposal: z.string().nullable(),
  deadline_at: z.date(),
});
const responseSchema = z.union([
  proposalSchema,
  // Application-authored runner failure handoffs extend the model's outcomes.
  z.object({
    kind: z.literal("handoff"),
    text: z.string().min(1).max(1500),
    reason: z.enum([
      "invalid_model_output",
      "ungrounded_claim",
      "invalid_tool_result",
      "catalog_unavailable",
      "model_unavailable",
      "budget_exhausted",
      "deadline",
      "context_overflow",
    ]),
  }),
]);
export class ResponseControlError extends Error {
  constructor(
    readonly reason:
      | "not_found"
      | "not_assignee"
      | "stale"
      | "window_closed"
      | "send_unavailable"
      | "uncertain_send"
      | "action_conflict"
      | "access_revoked",
  ) {
    super(reason);
  }
}

// A release is an injected deployment dependency, not something staff or a model
// can enable. The application composition uses the failed-candidate default.
export function createResponseWorkflow(
  database: Database,
  options: {
    channel?: MessageChannel;
    pageId?: string;
    appId?: string;
    // Explicit operator-authorized test of one conversation. This does not
    // release automation for the Page, merchant or other conversations.
    controlledTest?: {
      merchantId: string;
      conversationId: string;
      startsAt: string;
      expiresAt: string;
    };
    automation?: {
      released: boolean;
      modelFor: (merchantId: string) => ResponseModel;
      catalogFor: (merchantId: string) => ReadyStockCatalog;
    };
    now?: () => number;
    onEvent?: (event: ResponseRunEvent & { conversationId: string; runId: string }) => void;
    sendTimeoutMs?: number;
  } = {},
) {
  const now = options.now ?? Date.now;
  const released = options.automation?.released ?? AUTOMATION_RELEASE_READY;
  const test = options.controlledTest
    ? z
        .strictObject({
          merchantId: z.uuid(),
          conversationId: z.uuid(),
          startsAt: z.iso.datetime(),
          expiresAt: z.iso.datetime(),
        })
        .refine((scope) => {
          const duration = Date.parse(scope.expiresAt) - Date.parse(scope.startsAt);
          return duration > 0 && duration <= 900000;
        })
        .parse(options.controlledTest)
    : undefined;
  const automationEnabled = (c: Conversation) =>
    test
      ? c.merchant_id === test.merchantId &&
        c.id === test.conversationId &&
        now() >= Date.parse(test.startsAt) &&
        now() < Date.parse(test.expiresAt)
      : released;
  const queryConversation = `select c.*,p.merchant_id,p.page_id,p.app_id,p.enabled,u.name assignee_name from conversations c join page_connections p on p.id=c.page_connection_id left join auth_user u on u.id=c.assignee_id where c.id=$1 and p.merchant_id=$2`;
  async function withConversation<T>(
    merchantId: string,
    id: string,
    operation: (client: Client, c: Conversation) => Promise<T>,
  ): Promise<T> {
    const client = await database.pool.connect();
    let lock: string | undefined;
    let lockAttempted = false;
    let destroy = false;
    try {
      const initial = (await client.query(queryConversation, [id, merchantId])).rows[0];
      if (!initial) throw new ResponseControlError("not_found");
      const c = conversationSchema.parse(initial);
      const key = JSON.stringify([c.page_connection_id, c.customer_id]);
      lockAttempted = true;
      await client.query("select pg_advisory_lock(hashtextextended($1,0))", [key]);
      lock = key;
      const current = (await client.query(queryConversation, [id, merchantId])).rows[0];
      if (!current) throw new ResponseControlError("not_found");
      return await operation(client, conversationSchema.parse(current));
    } finally {
      if (lock) {
        try {
          await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [lock]);
        } catch {
          destroy = true;
        }
      } else if (lockAttempted) destroy = true;
      client.release(destroy);
    }
  }
  async function membership(client: Client, c: Conversation, userId: string) {
    const row = (
      await client.query(
        "select role from merchant_memberships where merchant_id=$1 and user_id=$2",
        [c.merchant_id, userId],
      )
    ).rows[0];
    if (!row) throw new ResponseControlError("not_found");
    return z.enum(["owner", "staff"]).parse(row.role);
  }
  const windowOpen = (c: Conversation) =>
    c.last_message_at.getTime() <= now() && now() < c.last_message_at.getTime() + 86400000;
  const available = (c: Conversation) =>
    !!options.channel && c.enabled && c.page_id === options.pageId && c.app_id === options.appId;
  async function unresolved(client: Client, c: Conversation) {
    return (
      (
        await client.query(
          "select id from outbound_actions where conversation_id=$1 and status in ('sending','uncertain') limit 1",
          [c.id],
        )
      ).rows.length > 0
    );
  }
  async function pause(client: Client, c: Conversation, status: string) {
    await client.query(
      "update conversations set mode='human',control_revision=control_revision+1,response_status=$2,pending_since=null where id=$1",
      [c.id, status],
    );
  }
  async function fresh(
    client: Client,
    c: Conversation,
    contextRevision: number,
    controlRevision: number,
  ) {
    // Page enablement can change independently of the conversation fence.
    const latest = (await client.query(queryConversation, [c.id, c.merchant_id])).rows[0];
    if (!latest) throw new ResponseControlError("not_found");
    c = conversationSchema.parse(latest);
    if (!c.enabled) throw new ResponseControlError("access_revoked");
    if (c.context_revision !== contextRevision || c.control_revision !== controlRevision)
      throw new ResponseControlError("stale");
    if (!windowOpen(c)) throw new ResponseControlError("window_closed");
    if (
      (
        await client.query(
          "select id from inbound_messages where page_connection_id=$1 and customer_id=$2 and conversation_id is null limit 1",
          [c.page_connection_id, c.customer_id],
        )
      ).rows.length
    )
      throw new ResponseControlError("stale");
  }
  async function dispatch(
    client: Client,
    c: Conversation,
    input: {
      id: string;
      text: string;
      author: "agent" | "staff";
      staffId?: string;
      runId?: string;
      handoff: boolean;
    },
  ) {
    if (!available(c) || !options.channel) throw new ResponseControlError("send_unavailable");
    if (input.author === "agent" && !automationEnabled(c))
      throw new ResponseControlError("send_unavailable");
    if (await unresolved(client, c)) throw new ResponseControlError("uncertain_send");
    if (input.staffId) await membership(client, c, input.staffId);
    // Autocommit the attempt BEFORE external I/O. The session fence stays held
    // across I/O so a takeover committed before this gate always wins. A takeover
    // after the gate waits for this bounded attempt; it cannot recall a send.
    const inserted = await client.query(
      "insert into outbound_actions(id,conversation_id,run_id,author,staff_id,context_revision,control_revision,text,status) values($1,$2,$3,$4,$5,$6,$7,$8,'sending') on conflict do nothing returning id",
      [
        input.id,
        c.id,
        input.runId ?? null,
        input.author,
        input.staffId ?? null,
        c.context_revision,
        c.control_revision,
        input.text,
      ],
    );
    if (!inserted.rowCount) throw new ResponseControlError("action_conflict");
    async function recordOutcome(result: SendResult, blockedReason?: string) {
      // Only the result recording is transactional; the external request above
      // it never runs inside a transaction. A crash before commit leaves the
      // durable sending marker uncertain rather than half-recording acceptance.
      await client.query("begin");
      try {
        await client.query(
          "update outbound_actions set status=$2,provider_message_id=$3 where id=$1 and conversation_id=$4",
          [
            input.id,
            result.status,
            result.status === "accepted" ? result.providerMessageId : null,
            c.id,
          ],
        );
        if (blockedReason || input.handoff || result.status !== "accepted")
          await pause(
            client,
            c,
            blockedReason ??
              (result.status === "accepted"
                ? "staff_handoff"
                : result.status === "uncertain"
                  ? "uncertain_send"
                  : "send_rejected"),
          );
        else
          await client.query(
            "update conversations set response_status=$2,handled_revision=greatest(handled_revision,$3) where id=$1",
            [
              c.id,
              input.author === "staff" ? "staff_replied" : "agent_replied",
              c.context_revision,
            ],
          );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      }
    }
    // Persistence can wait on database I/O after the earlier eligibility check.
    // Recheck time with no await between this gate and starting the provider call.
    // A failed gate is known not to have sent; it must not become uncertainty.
    if (!windowOpen(c) || (input.author === "agent" && !automationEnabled(c))) {
      const reason = windowOpen(c) ? "send_unavailable" : "window_closed";
      await recordOutcome({ status: "rejected" }, reason);
      throw new ResponseControlError(reason);
    }
    const result = await sendOnce(
      options.channel,
      { actionId: input.id, pageId: c.page_id, customerId: c.customer_id, text: input.text },
      options.sendTimeoutMs,
    );
    await recordOutcome(result);
    return { actionId: input.id, status: result.status };
  }
  async function control(merchantId: string, id: string, userId: string) {
    return withConversation(merchantId, id, async (client, c) => {
      const role = await membership(client, c, userId);
      const actions = z
        .array(actionSchema)
        .parse(
          (
            await client.query(
              "select * from outbound_actions where conversation_id=$1 order by created_at desc,id desc limit 50",
              [id],
            )
          ).rows,
        );
      return {
        mode: c.mode,
        assigneeId: c.assignee_id,
        assigneeName: c.assignee_name,
        isAssignee: c.assignee_id === userId,
        canTakeOver: !c.assignee_id || c.assignee_id === userId || role === "owner",
        contextRevision: c.context_revision,
        controlRevision: c.control_revision,
        status: c.response_status,
        automationReleased: automationEnabled(c),
        sendingAvailable: available(c),
        windowOpen: windowOpen(c),
        replyWindowEndsAt: new Date(c.last_message_at.getTime() + 86400000).toISOString(),
        actions: actions.map((a) => ({
          id: a.id,
          author: a.author,
          text: a.text,
          status: a.status,
          createdAt: a.created_at.toISOString(),
        })),
      };
    });
  }
  async function changeControl(merchantId: string, id: string, userId: string, raw: unknown) {
    const command = controlCommandSchema.parse(raw);
    await withConversation(merchantId, id, async (client, c) => {
      const role = await membership(client, c, userId);
      if (command.controlRevision !== c.control_revision) throw new ResponseControlError("stale");
      if (command.operation === "takeover") {
        if (c.assignee_id && c.assignee_id !== userId && role !== "owner")
          throw new ResponseControlError("not_assignee");
        await client.query(
          "update conversations set mode='human',assignee_id=$2,control_revision=control_revision+1,pending_since=null,response_status='staff_control' where id=$1",
          [id, userId],
        );
      } else {
        if (c.mode !== "human" || c.assignee_id !== userId)
          throw new ResponseControlError("not_assignee");
        if (await unresolved(client, c)) throw new ResponseControlError("uncertain_send");
        await client.query(
          "update conversations set mode='ai',assignee_id=null,control_revision=control_revision+1,pending_since=now(),response_status=$2 where id=$1",
          [id, automationEnabled(c) ? "waiting" : "automation_disabled"],
        );
      }
    });
    return control(merchantId, id, userId);
  }
  async function sendStaff(merchantId: string, id: string, userId: string, raw: unknown) {
    const input = staffReplySchema.parse(raw);
    return withConversation(merchantId, id, async (client, c) => {
      await membership(client, c, userId);
      const existing = (
        await client.query("select * from outbound_actions where id=$1 and conversation_id=$2", [
          input.actionId,
          id,
        ])
      ).rows[0];
      if (existing) {
        const action = actionSchema.parse(existing);
        if (
          existing.conversation_id !== id ||
          action.author !== "staff" ||
          action.staff_id !== userId ||
          action.text !== input.text ||
          action.context_revision !== input.contextRevision ||
          action.control_revision !== input.controlRevision
        )
          throw new ResponseControlError("action_conflict");
        // A persisted sending row after acquiring its fence means the original
        // process stopped before recording a receipt. Never resend this action.
        if (action.status === "sending") {
          await client.query("update outbound_actions set status='uncertain' where id=$1", [
            action.id,
          ]);
          await pause(client, c, "uncertain_send");
          return { actionId: action.id, status: "uncertain" as const };
        }
        if (action.status === "accepted")
          await client.query(
            "update conversations set handled_revision=greatest(handled_revision,$2),response_status=case when mode='human' and context_revision=$2 and control_revision=$3 then 'staff_replied' else response_status end where id=$1",
            [id, action.context_revision, action.control_revision],
          );
        return { actionId: action.id, status: action.status };
      }
      if (c.mode !== "human" || c.assignee_id !== userId)
        throw new ResponseControlError("not_assignee");
      await fresh(client, c, input.contextRevision, input.controlRevision);
      return dispatch(client, c, {
        id: input.actionId,
        text: input.text,
        author: "staff",
        staffId: userId,
        handoff: false,
      });
    });
  }

  // Operator-only reconciliation after checking Messenger/provider evidence.
  // No HTTP route, model tool, retry or inferred timeout outcome can call this.
  async function reconcile(merchantId: string, id: string, ownerUserId: string, raw: unknown) {
    const input = reconcileSendSchema.parse(raw);
    return withConversation(merchantId, id, async (client, c) => {
      if ((await membership(client, c, ownerUserId)) !== "owner")
        throw new ResponseControlError("not_assignee");
      const row = (
        await client.query("select * from outbound_actions where id=$1 and conversation_id=$2", [
          input.actionId,
          id,
        ])
      ).rows[0];
      if (!row) throw new ResponseControlError("not_found");
      const action = actionSchema.parse(row);
      if (!["sending", "uncertain"].includes(action.status)) {
        if (
          action.status !== input.status ||
          (input.status === "accepted" && row.provider_message_id !== input.providerMessageId)
        )
          throw new ResponseControlError("action_conflict");
        return { actionId: input.actionId, status: input.status };
      }
      await client.query("begin");
      try {
        await client.query(
          "update outbound_actions set status=$2,provider_message_id=$3 where id=$1 and conversation_id=$4",
          [
            input.actionId,
            input.status,
            input.status === "accepted" ? input.providerMessageId : null,
            id,
          ],
        );
        await pause(client, c, "staff_control");
        if (input.status === "accepted")
          await client.query(
            "update conversations set handled_revision=greatest(handled_revision,$2) where id=$1",
            [id, action.context_revision],
          );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      }
      return { actionId: input.actionId, status: input.status };
    });
  }

  async function snapshot(client: Client, c: Conversation): Promise<Turn> {
    const incoming = z
      .array(
        z.object({
          id: z.uuid(),
          text: z.string().nullable(),
          attachment_count: z.number(),
          sent_at: z.date(),
          received_at: z.date(),
          accepted_sequence: z.coerce.number(),
        }),
      )
      .parse(
        (
          await client.query(
            "select * from inbound_messages where page_connection_id=$1 and customer_id=$2 and ($3::timestamptz is null or received_at >= $3) order by accepted_sequence desc limit 201",
            [c.page_connection_id, c.customer_id, test?.startsAt ?? null],
          )
        ).rows,
      )
      .reverse();
    const outgoing = z
      .array(actionSchema)
      .parse(
        (
          await client.query(
            "select * from outbound_actions where conversation_id=$1 and status='accepted' and ($2::timestamptz is null or created_at >= $2) order by created_at desc limit 20",
            [c.id, test?.startsAt ?? null],
          )
        ).rows,
      );
    const current = incoming.filter((m) => m.accepted_sequence > c.handled_revision);
    const history = [
      ...incoming.map((m) => ({
        id: m.id,
        role: "customer" as const,
        text: m.attachment_count ? "[Attachment received; content unavailable]" : (m.text ?? ""),
        sentAt: m.sent_at.getTime(),
        order: m.received_at.getTime(),
        acceptanceOrder: m.accepted_sequence,
      })),
      ...outgoing.map((m) => ({
        id: m.id,
        role: m.author,
        text: m.text,
        sentAt: m.created_at.getTime(),
        order: m.created_at.getTime(),
        acceptanceOrder: Number.MAX_SAFE_INTEGER,
      })),
    ]
      .sort(
        (a, b) =>
          a.order - b.order || a.acceptanceOrder - b.acceptanceOrder || a.id.localeCompare(b.id),
      )
      .slice(-200);
    const text = current.map((m) => m.text ?? "").join(" ");
    const language = /[\u0980-\u09FF]/.test(text)
      ? "bn"
      : /\b(ase|ache|koto|chai|lagbe|vai|bhai|pabo|hobe|ta|den|dam|ki)\b/i.test(text)
        ? "bn-Latn"
        : "en";
    // Runner message ordinals describe this bounded snapshot. The durable run
    // retains the database receipt/control revisions for all freshness checks.
    return {
      merchantId: c.merchant_id,
      conversationId: c.id,
      customerId: c.customer_id,
      revision: Math.max(c.context_revision, history.length),
      controlRevision: c.control_revision,
      mode: c.mode,
      connectionEnabled: c.enabled,
      language,
      lastCustomerMessageAt: c.last_message_at.getTime(),
      // Explicit handback starts a fresh preparation deadline, never a fresh
      // Messenger window (which always uses the provider's customer timestamp).
      finalReceivedAt: Math.max(c.last_received_at.getTime(), c.pending_since?.getTime() ?? 0),
      currentMessageIds: current.map((m) => m.id),
      messages: history.map((m, i) => ({
        id: m.id,
        revision: i + 1,
        role: m.role,
        sentAt: m.sentAt,
        text: m.text,
      })),
    };
  }
  async function processNext(signal?: AbortSignal) {
    if ((!released && !test) || !options.automation || !options.channel) return null;
    if (test && (now() < Date.parse(test.startsAt) || now() >= Date.parse(test.expiresAt)))
      return null;
    if (signal?.aborted) return null;
    const automation = options.automation;
    // Reconcile expired preparations and abandoned attempts before admitting new
    // work. No restarted worker repeats a model run or uncertain external write.
    const candidate = (
      await database.pool.query(
        `select c.id,p.merchant_id from conversations c join page_connections p on p.id=c.page_connection_id where p.enabled and p.page_id=$1 and p.app_id=$2
      and ($3::uuid is null or (p.merchant_id=$3 and c.id=$4 and exists (
        select 1 from inbound_messages m where m.page_connection_id=c.page_connection_id
        and m.customer_id=c.customer_id and m.received_at >= $5))) and (
      exists(select 1 from outbound_actions a where a.conversation_id=c.id and a.status='sending') or
      exists(select 1 from response_runs r where r.conversation_id=c.id and (r.status='ready' or (r.status='preparing' and r.deadline_at<=now()))) or
      (c.mode='ai' and c.pending_since is not null and c.context_revision>c.handled_revision and least(c.pending_since+interval '15 seconds',greatest(c.pending_since,c.last_received_at)+interval '3 seconds')<=now())
    ) order by c.last_received_at,c.id limit 1`,
        [
          options.pageId,
          options.appId,
          test?.merchantId ?? null,
          test?.conversationId ?? null,
          test?.startsAt ?? null,
        ],
      )
    ).rows[0];
    if (!candidate) return null;
    const target = z.object({ id: z.uuid(), merchant_id: z.uuid() }).parse(candidate);
    const prepared = await withConversation(target.merchant_id, target.id, async (client, c) => {
      if (!automationEnabled(c)) return null;
      if (await unresolved(client, c)) {
        await client.query(
          "update outbound_actions set status='uncertain' where conversation_id=$1 and status='sending'",
          [c.id],
        );
        await client.query(
          "update response_runs set status='blocked',reason='uncertain_send' where conversation_id=$1 and status in ('preparing','ready')",
          [c.id],
        );
        await pause(client, c, "uncertain_send");
        return null;
      }
      const prior = runSchema
        .optional()
        .parse(
          (
            await client.query(
              "select * from response_runs where conversation_id=$1 and status in ('preparing','ready') order by started_at limit 1",
              [c.id],
            )
          ).rows[0],
        );
      if (prior) {
        const recorded = (
          await client.query(
            "select status from outbound_actions where run_id=$1 and conversation_id=$2",
            [prior.id, c.id],
          )
        ).rows[0];
        if (recorded?.status === "accepted" || recorded?.status === "rejected") {
          await client.query("begin");
          try {
            await client.query("update response_runs set status='completed' where id=$1", [
              prior.id,
            ]);
            if (recorded.status === "accepted")
              await client.query(
                "update conversations set handled_revision=greatest(handled_revision,$2) where id=$1",
                [c.id, prior.context_revision],
              );
            if (c.control_revision === prior.control_revision && c.mode === "ai") {
              if (recorded.status === "rejected") await pause(client, c, "send_rejected");
              else if (
                prior.proposal &&
                responseSchema.parse(JSON.parse(prior.proposal)).kind === "handoff"
              )
                await pause(client, c, "staff_handoff");
              else
                await client.query("update conversations set response_status=$2 where id=$1", [
                  c.id,
                  c.context_revision === prior.context_revision ? "agent_replied" : "waiting",
                ]);
            }
            await client.query("commit");
          } catch (error) {
            await client.query("rollback").catch(() => {});
            throw error;
          }
          return null;
        }
        if (
          prior.context_revision !== c.context_revision ||
          prior.control_revision !== c.control_revision ||
          c.mode !== "ai"
        ) {
          await client.query(
            "update response_runs set status='blocked',reason='superseded' where id=$1",
            [prior.id],
          );
          return null;
        }
        if (prior.status === "preparing" && prior.deadline_at.getTime() > now()) return null;
        if (prior.status === "preparing") {
          await client.query(
            "update response_runs set status='blocked',reason='interrupted' where id=$1",
            [prior.id],
          );
          await pause(client, c, "interrupted_run");
          return null;
        }
        return { c, run: prior, turn: null, hasAttachments: false };
      }
      if (
        c.mode !== "ai" ||
        !c.pending_since ||
        c.context_revision <= c.handled_revision ||
        turnReadyAt(
          c.pending_since.getTime(),
          Math.max(c.pending_since.getTime(), c.last_received_at.getTime()),
        ) > now()
      )
        return null;
      try {
        await fresh(client, c, c.context_revision, c.control_revision);
      } catch (error) {
        if (!(error instanceof ResponseControlError)) throw error;
        if (error.reason === "stale") return null;
        await pause(client, c, error.reason);
        return null;
      }
      const row = (
        await client.query(
          "insert into response_runs(conversation_id,context_revision,control_revision,status,deadline_at) values($1,$2,$3,'preparing',$4) on conflict do nothing returning *",
          [
            c.id,
            c.context_revision,
            c.control_revision,
            new Date(Math.max(c.last_received_at.getTime(), c.pending_since.getTime()) + 30000),
          ],
        )
      ).rows[0];
      if (!row) return null;
      const run = runSchema.parse(row);
      await client.query("update conversations set response_status='preparing' where id=$1", [
        c.id,
      ]);
      const attachment = (
        await client.query(
          "select exists(select 1 from inbound_messages where page_connection_id=$1 and customer_id=$2 and accepted_sequence>$3 and attachment_count>0 and ($4::timestamptz is null or received_at >= $4)) present",
          [c.page_connection_id, c.customer_id, c.handled_revision, test?.startsAt ?? null],
        )
      ).rows[0];
      return {
        c,
        run,
        turn: await snapshot(client, c),
        hasAttachments: z.object({ present: z.boolean() }).parse(attachment).present,
      };
    });
    if (!prepared) return null;
    const { c, run } = prepared;
    let proposal: Response | undefined;
    let preparationFailure: "budget_exhausted" | "model_unavailable" | undefined;
    let preparationResult: Awaited<ReturnType<typeof runCustomerResponse>> | undefined;
    if (prepared.turn) {
      const turn = prepared.turn;
      const abort = new AbortController();
      let checkPromise: Promise<void> | undefined;
      let stale = false;
      const onAbort = () => abort.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) abort.abort();
      const timer = setInterval(() => {
        if (checkPromise) return;
        checkPromise = database.pool
          .query(
            "select c.context_revision,c.control_revision,c.mode,p.enabled from conversations c join page_connections p on p.id=c.page_connection_id where c.id=$1 and p.merchant_id=$2",
            [c.id, c.merchant_id],
          )
          .then((result) => {
            const state = result.rows[0];
            if (
              !state ||
              !automationEnabled(c) ||
              Number(state.context_revision) !== run.context_revision ||
              state.control_revision !== run.control_revision ||
              state.mode !== "ai" ||
              !state.enabled
            ) {
              stale = true;
              abort.abort();
            }
          })
          .catch(() => {
            stale = true;
            abort.abort();
          })
          .finally(() => {
            checkPromise = undefined;
          });
      }, 200);
      try {
        if (prepared.hasAttachments) {
          proposal = {
            kind: "handoff",
            reason: "unsupported_request",
            text: handoffText[turn.language],
          };
        } else if (turn.currentMessageIds.length > 200 || turn.messages.length > 200) {
          proposal = {
            kind: "handoff",
            reason: "context_overflow",
            text: handoffText[turn.language],
          };
        } else {
          preparationResult = await runCustomerResponse(turn, {
            model: options.automation.modelFor(c.merchant_id),
            catalog: options.automation.catalogFor(c.merchant_id),
            signal: abort.signal,
            checkCurrent: () => (stale ? "superseded" : undefined),
            onEvent: (event) =>
              options.onEvent?.({ ...event, conversationId: c.id, runId: run.id }),
          });
          if (preparationResult.status === "ready") proposal = preparationResult.proposal;
        }
      } catch (error) {
        const reason = error instanceof ModelExecutionError ? error.failure : "model_unavailable";
        preparationFailure = reason;
        proposal = {
          kind: "handoff",
          reason,
          text: failureHandoffText(reason, turn.language),
        };
      } finally {
        clearInterval(timer);
        abort.abort();
        signal?.removeEventListener("abort", onAbort);
        await checkPromise;
      }
      // Persistence is outside the model/provider catch: a database fault must
      // propagate unchanged, never be retried or relabelled as model failure.
      const failure =
        preparationFailure ??
        (preparationResult?.status === "ready"
          ? preparationResult.failure
          : preparationResult?.reason);
      if (failure && preparationResult?.status !== "blocked")
        await database.pool.query("update response_runs set reason=$2 where id=$1", [
          run.id,
          failure,
        ]);
      emitResponseRunEvent(options.onEvent, {
        operation: "preparation",
        attempt: 1,
        outcome: failure ? "error" : "success",
        durationMs: Math.max(0, now() - (run.deadline_at.getTime() - 30000)),
        ...(failure ? { failure } : {}),
        conversationId: c.id,
        runId: run.id,
      });
    } else if (run.proposal) {
      proposal = responseSchema.parse(JSON.parse(run.proposal));
    }
    return withConversation(c.merchant_id, c.id, async (client, current) => {
      try {
        if (current.mode !== "ai" || !proposal || signal?.aborted)
          throw new ResponseControlError("stale");
        await fresh(client, current, run.context_revision, run.control_revision);
        if (await unresolved(client, current)) throw new ResponseControlError("uncertain_send");
        if (now() >= run.deadline_at.getTime() && proposal.kind !== "handoff") {
          await client.query("update response_runs set reason='deadline' where id=$1", [run.id]);
          proposal = {
            kind: "handoff",
            reason: "deadline",
            text: failureHandoffText("deadline", prepared.turn?.language ?? "en"),
          };
        }
        if (proposal.kind === "clarify") {
          const prior = (
            await client.query(
              "select r.proposal from response_runs r join outbound_actions a on a.run_id=r.id and a.conversation_id=r.conversation_id where r.conversation_id=$1 and r.status='completed' and a.status='accepted' and r.id<>$2 and ($3::timestamptz is null or r.started_at >= $3) order by r.started_at desc limit 1",
              [current.id, run.id, test?.startsAt ?? null],
            )
          ).rows[0];
          if (prior?.proposal) {
            const parsed = responseSchema.parse(JSON.parse(prior.proposal));
            if (parsed.kind === "clarify" && parsed.missing === proposal.missing) {
              await client.query(
                "update response_runs set reason='repeated_clarification' where id=$1",
                [run.id],
              );
              proposal = {
                kind: "handoff",
                reason: "unverified_facts",
                text: handoffText[prepared.turn?.language ?? "en"],
              };
            }
          }
        }
        if (proposal.kind === "answer") {
          // Re-read referenced variants immediately before dispatch. Prose quality
          // is separately release-gated; structured claims cannot authorize prose.
          const verifyProposal = proposal;
          const controller = new AbortController();
          const verificationStartedAt = now();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const verification = (async () => {
              for (const claim of verifyProposal.claims) {
                const product = productSchema.parse(
                  await automation
                    .catalogFor(current.merchant_id)
                    .getProduct(claim.productId, { signal: controller.signal }),
                );
                const variant = product.variants.find((v) => v.id === claim.variantId);
                if (
                  product.id !== claim.productId ||
                  product.currency !== claim.currency ||
                  !variant ||
                  variant.priceMinor !== claim.priceMinor ||
                  variant.availableStock !== claim.availableStock
                )
                  throw new ResponseControlError("stale");
              }
            })();
            await Promise.race([
              verification,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => {
                    controller.abort();
                    reject(new Error("Catalog validation deadline"));
                  },
                  Math.max(1, Math.min(5000, run.deadline_at.getTime() - now())),
                );
              }),
            ]);
            emitResponseRunEvent(options.onEvent, {
              operation: "verification",
              attempt: 1,
              outcome: "success",
              durationMs: Math.max(0, now() - verificationStartedAt),
              conversationId: c.id,
              runId: run.id,
            });
          } catch {
            emitResponseRunEvent(options.onEvent, {
              operation: "verification",
              attempt: 1,
              outcome: "error",
              failure: "unverified_facts",
              durationMs: Math.max(0, now() - verificationStartedAt),
              conversationId: c.id,
              runId: run.id,
            });
            await client.query("update response_runs set reason='unverified_facts' where id=$1", [
              run.id,
            ]);
            proposal = {
              kind: "handoff",
              reason: "unverified_facts",
              text: handoffText[prepared.turn?.language ?? "en"],
            };
          } finally {
            if (timer) clearTimeout(timer);
            controller.abort();
          }
        }
        await fresh(client, current, run.context_revision, run.control_revision);
        if (signal?.aborted) throw new ResponseControlError("stale");
        if (now() > run.deadline_at.getTime() && proposal.kind !== "handoff") {
          await client.query("update response_runs set reason='deadline' where id=$1", [run.id]);
          proposal = {
            kind: "handoff",
            reason: "deadline",
            text: failureHandoffText("deadline", prepared.turn?.language ?? "en"),
          };
        }
        await client.query("update response_runs set status='ready',proposal=$2 where id=$1", [
          run.id,
          JSON.stringify(proposal),
        ]);
        await client.query(
          "update conversations set handled_revision=$2,pending_since=null where id=$1",
          [current.id, run.context_revision],
        );
        const result = await dispatch(client, current, {
          id: run.id,
          text: proposal.text,
          author: "agent",
          runId: run.id,
          handoff: proposal.kind === "handoff",
        });
        await client.query("update response_runs set status='completed' where id=$1", [run.id]);
        return result;
      } catch (error) {
        const reason = error instanceof ResponseControlError ? error.reason : "dispatch_validation";
        await client.query("update response_runs set status='blocked',reason=$2 where id=$1", [
          run.id,
          reason,
        ]);
        if (reason !== "stale") await pause(client, current, reason);
        else if (
          current.mode === "ai" &&
          current.context_revision === run.context_revision &&
          current.control_revision === run.control_revision
        )
          await pause(client, current, "interrupted_run");
        if (!(error instanceof ResponseControlError)) throw error;
        return { status: "blocked", reason };
      }
    });
  }
  return { control, changeControl, sendStaff, reconcile, processNext };
}
