import { timelineCursorSchema } from "@fcom/contracts";
import type { createDatabase } from "@fcom/db";
import { conversations, inboundMessages, memberships, pageConnections } from "@fcom/db/schema";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { IncomingMessage } from "./messenger.ts";

type Database = ReturnType<typeof createDatabase>["db"];
export class InboxError extends Error {
  constructor(
    public readonly reason: "owner_required" | "page_already_bound" | "page_not_connected",
  ) {
    super(reason);
  }
}

/** Operator command only: the supplied owner must already belong to this merchant. */
export async function connectPage(
  db: Database,
  input: {
    merchantId: string;
    ownerUserId: string;
    pageId: string;
    pageName: string;
    appId: string;
  },
) {
  return db.transaction(async (tx) => {
    const [membership] = await tx
      .select()
      .from(memberships)
      .where(
        and(
          eq(memberships.merchantId, input.merchantId),
          eq(memberships.userId, input.ownerUserId),
          eq(memberships.role, "owner"),
        ),
      )
      .for("share");
    if (!membership) throw new InboxError("owner_required");
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`page:${input.pageId}`}, 0))`,
    );
    const [existing] = await tx
      .select()
      .from(pageConnections)
      .where(eq(pageConnections.pageId, input.pageId));
    if (existing && (existing.merchantId !== input.merchantId || existing.appId !== input.appId))
      throw new InboxError("page_already_bound");
    const [connection] = await tx
      .insert(pageConnections)
      .values({
        merchantId: input.merchantId,
        pageId: input.pageId,
        pageName: input.pageName,
        appId: input.appId,
        verifiedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: pageConnections.pageId,
        set: { pageName: input.pageName, verifiedAt: new Date() },
      })
      .returning({ id: pageConnections.id });
    if (!connection) throw new Error("Page connection not saved");
    return connection;
  });
}

export function createInbox(db: Database) {
  async function readConversations(
    merchantId: string,
    offset: number,
    options?: { filter: "all" | "needs_staff" | "mine"; userId: string; conversationId?: string },
  ) {
    const filter = options?.filter ?? "all";
    const userId = options?.userId ?? null;
    const result = await db.execute(sql`with summaries as (
        select c.id,p.page_name,c.customer_id,c.last_message_at,
        greatest(c.last_received_at,coalesce(a.created_at,c.last_received_at)) last_activity_at,
        case when a.created_at>m.received_at then left(a.text,160) else left(m.text,160) end preview_text,
        case when a.created_at>m.received_at then a.author else 'customer' end preview_author,
        case when a.created_at>m.received_at then 0 else coalesce(m.attachment_count,0) end preview_attachment_count,
        c.mode,u.name assignee_name,coalesce(c.assignee_id=${userId},false) assigned_to_me,
        (c.mode='human' and (c.context_revision>c.handled_revision or c.response_status in ('staff_handoff','uncertain_send','send_rejected','interrupted_run','window_closed','dispatch_validation','access_revoked','send_unavailable'))) needs_staff
        from conversations c join page_connections p on p.id=c.page_connection_id
        left join auth_user u on u.id=c.assignee_id
        left join lateral (select text,attachment_count,received_at from inbound_messages where conversation_id=c.id and page_connection_id=c.page_connection_id order by accepted_sequence desc limit 1) m on true
        left join lateral (select text,author,created_at from outbound_actions where conversation_id=c.id and status='accepted' order by created_at desc,id desc limit 1) a on true
        where p.merchant_id=${merchantId} and ${options?.conversationId ? sql`c.id=${options.conversationId}` : sql`true`}
      ) select * from summaries where ${filter}='all' or (${filter}='needs_staff' and needs_staff) or (${filter}='mine' and assigned_to_me)
      order by last_activity_at desc,id desc offset ${offset} limit 51`);
    const rows = z
      .array(
        z.object({
          id: z.uuid(),
          page_name: z.string(),
          customer_id: z.string(),
          last_message_at: z.coerce.date(),
          last_activity_at: z.coerce.date(),
          preview_text: z.string().nullable(),
          preview_author: z.enum(["customer", "staff", "agent"]),
          preview_attachment_count: z.number(),
          mode: z.enum(["human", "ai"]),
          assignee_name: z.string().nullable(),
          assigned_to_me: z.boolean(),
          needs_staff: z.boolean(),
        }),
      )
      .parse(result.rows);
    return {
      items: rows.slice(0, 50).map((row) => ({
        id: row.id,
        pageName: row.page_name,
        customerId: row.customer_id,
        lastMessageAt: row.last_message_at.toISOString(),
        lastActivityAt: row.last_activity_at.toISOString(),
        previewText: row.preview_text,
        previewAuthor: row.preview_author,
        previewAttachmentCount: row.preview_attachment_count,
        mode: row.mode,
        assigneeName: row.assignee_name,
        assignedToMe: row.assigned_to_me,
        needsStaff: row.needs_staff,
      })),
      nextOffset: rows.length > 50 ? offset + 50 : null,
    };
  }
  return {
    async receive(messages: IncomingMessage[], appId: string) {
      // A batch is all-or-nothing. In particular, an unbound Page is never acknowledged
      // as accepted, and a database failure cannot leave only part of a batch durable.
      await db.transaction(async (tx) => {
        for (const message of [...messages].sort((a, b) =>
          JSON.stringify([a.pageId, a.customerId]).localeCompare(
            JSON.stringify([b.pageId, b.customerId]),
          ),
        )) {
          const [page] = await tx
            .select({ id: pageConnections.id })
            .from(pageConnections)
            .where(
              and(eq(pageConnections.pageId, message.pageId), eq(pageConnections.appId, appId)),
            );
          if (!page) throw new InboxError("page_not_connected");
          // Receipt acceptance, assignment, takeover and dispatch share this fence.
          // A receipt committed before a send gate must invalidate that send even
          // while its worker assignment is still pending.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([page.id, message.customerId])}, 0))`,
          );
          const [duplicate] = await tx
            .select({ id: inboundMessages.id })
            .from(inboundMessages)
            .where(
              and(
                eq(inboundMessages.pageConnectionId, page.id),
                eq(inboundMessages.providerMessageId, message.messageId),
              ),
            );
          if (duplicate) continue;
          const inserted = await tx
            .insert(inboundMessages)
            .values({
              pageConnectionId: page.id,
              providerMessageId: message.messageId,
              customerId: message.customerId,
              sentAt: message.sentAt,
              text: message.text,
              attachmentCount: message.attachmentCount,
              receivedAt: new Date(),
            })
            .onConflictDoNothing({
              target: [inboundMessages.pageConnectionId, inboundMessages.providerMessageId],
            })
            .returning({
              id: inboundMessages.id,
              sequence: inboundMessages.acceptedSequence,
              receivedAt: inboundMessages.receivedAt,
            });
          const receipt = inserted[0];
          if (receipt) {
            await tx
              .update(pageConnections)
              .set({ lastReceivedAt: receipt.receivedAt })
              .where(eq(pageConnections.id, page.id));
            await tx
              .update(conversations)
              .set({
                contextRevision: receipt.sequence,
                lastReceivedAt: receipt.receivedAt,
                lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${message.sentAt})`,
                pendingSince: sql`coalesce(${conversations.pendingSince}, ${receipt.receivedAt})`,
              })
              .where(
                and(
                  eq(conversations.pageConnectionId, page.id),
                  eq(conversations.customerId, message.customerId),
                ),
              );
          }
        }
      });
    },
    async processNext(scope?: { merchantId: string; conversationId: string }) {
      return db.transaction(async (tx) => {
        const [message] = await tx
          .select()
          .from(inboundMessages)
          .where(
            and(
              isNull(inboundMessages.conversationId),
              scope
                ? sql`exists (
              select 1 from ${conversations} c join ${pageConnections} p on p.id=c.page_connection_id
              where c.id=${scope.conversationId}::uuid and p.merchant_id=${scope.merchantId}::uuid
              and c.page_connection_id=${inboundMessages.pageConnectionId}
              and c.customer_id=${inboundMessages.customerId}
            )`
                : undefined,
            ),
          )
          .orderBy(inboundMessages.receivedAt, inboundMessages.id)
          .limit(1)
          .for("update", { skipLocked: true });
        if (!message) return null;
        // Serializes concurrent processing of different messages in one conversation.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([message.pageConnectionId, message.customerId])}, 0))`,
        );
        const [conversation] = await tx
          .insert(conversations)
          .values({
            pageConnectionId: message.pageConnectionId,
            customerId: message.customerId,
            lastMessageAt: message.sentAt,
            contextRevision: message.acceptedSequence,
            lastReceivedAt: message.receivedAt,
            pendingSince: message.receivedAt,
          })
          .onConflictDoUpdate({
            target: [conversations.pageConnectionId, conversations.customerId],
            set: {
              lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${message.sentAt})`,
              contextRevision: sql`greatest(${conversations.contextRevision}, ${message.acceptedSequence})`,
              lastReceivedAt: sql`greatest(${conversations.lastReceivedAt}, ${message.receivedAt})`,
              pendingSince: sql`coalesce(${conversations.pendingSince}, ${message.receivedAt})`,
            },
          })
          .returning({ id: conversations.id });
        if (!conversation) throw new Error("Conversation not saved");
        await tx
          .update(inboundMessages)
          .set({ conversationId: conversation.id })
          .where(eq(inboundMessages.id, message.id));
        return { messageId: message.id, conversationId: conversation.id };
      });
    },
    async pages(merchantId: string) {
      const rows = await db
        .select()
        .from(pageConnections)
        .where(eq(pageConnections.merchantId, merchantId))
        .orderBy(pageConnections.pageName);
      return rows.map((page) => ({
        id: page.id,
        pageId: page.pageId,
        pageName: page.pageName,
        verifiedAt: page.verifiedAt.toISOString(),
        lastReceivedAt: page.lastReceivedAt?.toISOString() ?? null,
      }));
    },
    list: readConversations,
    async conversation(merchantId: string, conversationId: string, userId: string) {
      return (
        (await readConversations(merchantId, 0, { filter: "all", userId, conversationId }))
          .items[0] ?? null
      );
    },
    async timeline(
      merchantId: string,
      conversationId: string,
      cursor?: z.infer<typeof timelineCursorSchema>,
    ) {
      const parsedCursor = cursor ? timelineCursorSchema.parse(cursor) : undefined;
      // Capture the highest assigned incoming revision first and bound the read
      // to it. A receipt arriving between queries can never silently authorize a
      // draft based on an older page of history.
      const metadata = await db.execute(
        sql`select c.id,coalesce(max(m.accepted_sequence),0) revision from conversations c join page_connections p on p.id=c.page_connection_id left join inbound_messages m on m.conversation_id=c.id and m.page_connection_id=p.id where c.id=${conversationId} and p.merchant_id=${merchantId} group by c.id`,
      );
      const scope = z
        .object({ id: z.uuid(), revision: z.coerce.number().int().nonnegative() })
        .optional()
        .parse(metadata.rows[0]);
      if (!scope) return null;
      const cursorGate = parsedCursor
        ? sql`(sort_at,sort_sequence,id,kind)<(${parsedCursor.at}::timestamptz,${parsedCursor.sequence}::bigint,${parsedCursor.id}::uuid,${parsedCursor.kind}::text)`
        : sql`true`;
      const result = await db.execute(sql`with events as (
        select m.id,'incoming'::text kind,'customer'::text author,m.text,m.attachment_count,'received'::text status,m.received_at sort_at,m.accepted_sequence sort_sequence,m.sent_at
        from inbound_messages m join conversations c on c.id=m.conversation_id and c.page_connection_id=m.page_connection_id join page_connections p on p.id=c.page_connection_id
        where c.id=${scope.id} and p.merchant_id=${merchantId} and m.accepted_sequence<=${scope.revision}
        union all
        select a.id,'outgoing'::text,a.author,a.text,0,a.status,a.created_at,0::bigint,a.created_at
        from outbound_actions a join conversations c on c.id=a.conversation_id join page_connections p on p.id=c.page_connection_id
        where c.id=${scope.id} and p.merchant_id=${merchantId}
      ) select id,kind,author,text,attachment_count,status,sort_sequence,
        to_char(sort_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') occurred_at,
        to_char(sent_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') sent_at
      from events where ${cursorGate} order by sort_at desc,sort_sequence desc,id desc,kind desc limit 51`);
      const rows = z
        .array(
          z.object({
            id: z.uuid(),
            kind: z.enum(["incoming", "outgoing"]),
            author: z.enum(["customer", "staff", "agent"]),
            text: z.string().nullable(),
            attachment_count: z.number().int().nonnegative(),
            status: z.enum(["received", "sending", "accepted", "rejected", "uncertain"]),
            sort_sequence: z.coerce.number().int().nonnegative(),
            occurred_at: z.iso.datetime(),
            sent_at: z.iso.datetime(),
          }),
        )
        .parse(result.rows);
      const page = rows.slice(0, 50);
      const last = page.at(-1);
      const nextCursor =
        rows.length > 50 && last
          ? btoa(
              JSON.stringify({
                at: last.occurred_at,
                sequence: last.sort_sequence,
                id: last.id,
                kind: last.kind,
              }),
            )
              .replaceAll("+", "-")
              .replaceAll("/", "_")
              .replaceAll("=", "")
          : null;
      return {
        contextRevision: scope.revision,
        items: page.map((row) => ({
          id: row.id,
          kind: row.kind,
          author: row.author,
          text: row.text,
          attachmentCount: row.attachment_count,
          status: row.status,
          occurredAt: row.occurred_at,
          sentAt: row.sent_at,
        })),
        nextCursor,
      };
    },
    async messages(merchantId: string, conversationId: string, offset: number) {
      const [conversation] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .innerJoin(pageConnections, eq(pageConnections.id, conversations.pageConnectionId))
        .where(
          and(eq(conversations.id, conversationId), eq(pageConnections.merchantId, merchantId)),
        );
      if (!conversation) return null;
      const rows = await db
        .select({
          id: inboundMessages.id,
          text: inboundMessages.text,
          attachmentCount: inboundMessages.attachmentCount,
          sentAt: inboundMessages.sentAt,
          acceptedSequence: inboundMessages.acceptedSequence,
        })
        .from(inboundMessages)
        .innerJoin(pageConnections, eq(pageConnections.id, inboundMessages.pageConnectionId))
        .where(
          and(
            eq(inboundMessages.conversationId, conversation.id),
            eq(pageConnections.merchantId, merchantId),
          ),
        )
        .orderBy(desc(inboundMessages.acceptedSequence))
        .offset(offset)
        .limit(51);
      return {
        contextRevision: Math.max(0, ...rows.map((row) => row.acceptedSequence)),
        items: rows.slice(0, 50).map(({ acceptedSequence: _sequence, ...row }) => ({
          ...row,
          sentAt: row.sentAt.toISOString(),
        })),
        nextOffset: rows.length > 50 ? offset + 50 : null,
      };
    },
  };
}
