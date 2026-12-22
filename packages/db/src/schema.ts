import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const merchants = pgTable("merchants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const user = pgTable("auth_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable(
  "auth_session",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
  },
  (table) => [index("auth_session_user_idx").on(table.userId)],
);

export const account = pgTable(
  "auth_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    password: text("password"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("auth_account_provider_idx").on(table.providerId, table.accountId),
    index("auth_account_user_idx").on(table.userId),
  ],
);

export const verification = pgTable(
  "auth_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("auth_verification_identifier_idx").on(table.identifier)],
);

export const rateLimit = pgTable("auth_rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const merchantRole = pgEnum("merchant_role", ["owner", "staff"]);
export const memberships = pgTable(
  "merchant_memberships",
  {
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: merchantRole("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.merchantId, table.userId] }),
    index("merchant_memberships_user_idx").on(table.userId),
  ],
);

// Immutable creation receipts let clients reconcile a lost response without
// creating another merchant. An action ID never grants access on its own.
export const merchantCreationRequests = pgTable(
  "merchant_creation_requests",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    actionId: uuid("action_id").notNull(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    merchantName: text("merchant_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.actionId] }),
    uniqueIndex("merchant_creation_requests_merchant_idx").on(table.merchantId),
    check(
      "merchant_creation_name_valid",
      sql`char_length(${table.merchantName}) between 1 and 100`,
    ),
  ],
);

export const merchantCreationRates = pgTable(
  "merchant_creation_rates",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    count: integer("count").notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  },
  (table) => [check("merchant_creation_rate_count_valid", sql`${table.count} >= 0`)],
);

// Page ownership is immutable in this pilot; reconnecting cannot transfer history.
export const pageConnections = pgTable(
  "page_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull().unique(),
    pageName: text("page_name").notNull(),
    appId: text("app_id").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    enabled: boolean("enabled").notNull().default(true),
  },
  (table) => [index("page_connections_merchant_idx").on(table.merchantId)],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    pageConnectionId: uuid("page_connection_id")
      .notNull()
      .references(() => pageConnections.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
    mode: text("mode", { enum: ["human", "ai"] })
      .notNull()
      .default("human"),
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    contextRevision: bigint("context_revision", { mode: "number" }).notNull().default(0),
    controlRevision: integer("control_revision").notNull().default(0),
    handledRevision: bigint("handled_revision", { mode: "number" }).notNull().default(0),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }).notNull().defaultNow(),
    pendingSince: timestamp("pending_since", { withTimezone: true }),
    responseStatus: text("response_status").notNull().default("automation_disabled"),
  },
  (table) => [
    uniqueIndex("conversations_page_customer_idx").on(table.pageConnectionId, table.customerId),
    uniqueIndex("conversations_id_page_idx").on(table.id, table.pageConnectionId),
    index("conversations_page_latest_idx").on(table.pageConnectionId, table.lastMessageAt),
    check("conversation_mode_valid", sql`${table.mode} in ('human', 'ai')`),
    check(
      "conversation_revisions_valid",
      sql`${table.contextRevision} >= ${table.handledRevision} and ${table.handledRevision} >= 0 and ${table.controlRevision} >= 0`,
    ),
  ],
);

// A receipt is also the authoritative inbound message. Before processing it has no
// conversation; the worker assigns it atomically, without a second queue write.
export const inboundMessages = pgTable(
  "inbound_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    pageConnectionId: uuid("page_connection_id")
      .notNull()
      .references(() => pageConnections.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    customerId: text("customer_id").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    text: text("text"),
    attachmentCount: integer("attachment_count").notNull(),
    conversationId: uuid("conversation_id"),
    acceptedSequence: bigint("accepted_sequence", { mode: "number" }).generatedAlwaysAsIdentity(),
  },
  (table) => [
    uniqueIndex("inbound_messages_page_mid_idx").on(
      table.pageConnectionId,
      table.providerMessageId,
    ),
    index("inbound_messages_pending_idx").on(table.conversationId, table.receivedAt),
    index("inbound_messages_conversation_sent_idx").on(table.conversationId, table.sentAt),
    foreignKey({
      columns: [table.conversationId, table.pageConnectionId],
      foreignColumns: [conversations.id, conversations.pageConnectionId],
    }).onDelete("cascade"),
  ],
);

export const responseRuns = pgTable(
  "response_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    contextRevision: bigint("context_revision", { mode: "number" }).notNull(),
    controlRevision: integer("control_revision").notNull(),
    status: text("status", { enum: ["preparing", "ready", "blocked", "completed"] }).notNull(),
    proposal: text("proposal"),
    reason: text("reason"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("response_runs_revision_idx").on(
      table.conversationId,
      table.contextRevision,
      table.controlRevision,
    ),
    index("response_runs_status_idx").on(table.status, table.deadlineAt),
    check(
      "response_run_status_valid",
      sql`${table.status} in ('preparing','ready','blocked','completed')`,
    ),
  ],
);

export const outboundActions = pgTable(
  "outbound_actions",
  {
    id: uuid("id").primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => responseRuns.id, { onDelete: "cascade" }),
    author: text("author", { enum: ["staff", "agent"] }).notNull(),
    staffId: text("staff_id").references(() => user.id, { onDelete: "set null" }),
    contextRevision: bigint("context_revision", { mode: "number" }).notNull(),
    controlRevision: integer("control_revision").notNull(),
    text: text("text").notNull(),
    status: text("status", { enum: ["sending", "accepted", "rejected", "uncertain"] }).notNull(),
    providerMessageId: text("provider_message_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("outbound_actions_run_idx").on(table.runId),
    index("outbound_actions_conversation_idx").on(table.conversationId, table.createdAt),
    check(
      "outbound_status_valid",
      sql`${table.status} in ('sending','accepted','rejected','uncertain')`,
    ),
    check("outbound_author_valid", sql`${table.author} in ('staff','agent')`),
    check(
      "outbound_receipt_required",
      sql`${table.status} <> 'accepted' or ${table.providerMessageId} is not null`,
    ),
  ],
);

// Operator-installed allowance for future automatic preparation. Absence refuses
// admission. This is not subscription billing and not the synthetic experiment ledger.
// Deleting the merchant or rewriting history cannot erase a recorded allowance.
export const merchantRuntimeBudgets = pgTable(
  "merchant_runtime_budgets",
  {
    merchantId: uuid("merchant_id")
      .primaryKey()
      .references(() => merchants.id, { onDelete: "restrict" }),
    ceilingMicroUsd: bigint("ceiling_micro_usd", { mode: "number" }).notNull(),
    nonTokenReserveMicroUsd: bigint("non_token_reserve_micro_usd", { mode: "number" }).notNull(),
    maxCalls: integer("max_calls").notNull(),
    halted: boolean("halted").notNull().default(false),
    installedAt: timestamp("installed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "runtime_budget_ceiling_valid",
      sql`${table.ceilingMicroUsd} > 0 and ${table.ceilingMicroUsd} <= 9007199254740991`,
    ),
    check(
      "runtime_budget_reserve_valid",
      sql`${table.nonTokenReserveMicroUsd} >= 0 and ${table.nonTokenReserveMicroUsd} < ${table.ceilingMicroUsd} and ${table.nonTokenReserveMicroUsd} <= 9007199254740991`,
    ),
    check("runtime_budget_calls_valid", sql`${table.maxCalls} > 0`),
  ],
);

// Attempt keys are internal run identifiers, unique per merchant. Unsettled rows
// keep the full estimate so an unknown provider outcome cannot free the allowance.
export const merchantRuntimeReservations = pgTable(
  "merchant_runtime_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchantRuntimeBudgets.merchantId, { onDelete: "restrict" }),
    attemptKey: text("attempt_key").notNull(),
    reservedMicroUsd: bigint("reserved_micro_usd", { mode: "number" }).notNull(),
    chargedMicroUsd: bigint("charged_micro_usd", { mode: "number" }).notNull(),
    settled: boolean("settled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("merchant_runtime_reservations_attempt_idx").on(table.merchantId, table.attemptKey),
    index("merchant_runtime_reservations_merchant_idx").on(table.merchantId),
    check(
      "runtime_reservation_attempt_key_valid",
      sql`char_length(${table.attemptKey}) between 1 and 200`,
    ),
    check(
      "runtime_reservation_amount_valid",
      sql`${table.reservedMicroUsd} > 0 and ${table.chargedMicroUsd} >= 0 and ${table.chargedMicroUsd} <= ${table.reservedMicroUsd} and ${table.reservedMicroUsd} <= 9007199254740991`,
    ),
    check(
      "runtime_reservation_unsettled_holds_estimate",
      sql`${table.settled} or ${table.chargedMicroUsd} = ${table.reservedMicroUsd}`,
    ),
  ],
);

export const merchantRuntimeBudgetEvents = pgTable(
  "merchant_runtime_budget_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchantRuntimeBudgets.merchantId, { onDelete: "restrict" }),
    kind: text("kind").notNull(),
    ceilingMicroUsd: bigint("ceiling_micro_usd", { mode: "number" }).notNull(),
    previousMaxCalls: integer("previous_max_calls"),
    nextMaxCalls: integer("next_max_calls"),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("merchant_runtime_budget_events_merchant_idx").on(table.merchantId, table.createdAt),
    check(
      "runtime_budget_event_kind_valid",
      sql`${table.kind} in ('installed','call_allowance_raised','halted','invalid_usage')`,
    ),
    check(
      "runtime_budget_event_amounts_valid",
      sql`${table.ceilingMicroUsd} > 0 and ${table.ceilingMicroUsd} <= 9007199254740991 and char_length(${table.reason}) between 1 and 500 and (
        (${table.kind} = 'installed' and ${table.previousMaxCalls} is null and ${table.nextMaxCalls} > 0)
        or (${table.kind} = 'call_allowance_raised' and ${table.previousMaxCalls} > 0 and ${table.nextMaxCalls} > ${table.previousMaxCalls})
        or (${table.kind} in ('halted','invalid_usage') and ${table.previousMaxCalls} > 0 and ${table.nextMaxCalls} = ${table.previousMaxCalls})
      ) and (
        ${table.kind} <> 'invalid_usage' or ${table.reason} in ('unknown_reservation','settlement_conflict','settlement_exceeds_reservation')
      )`,
    ),
  ],
);

// One pending invitation per merchant and email. The token itself is never stored.
// Acceptance is not proof that the person controls the email address.
export const staffInvitations = pgTable(
  "staff_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedUserId: text("accepted_user_id").references(() => user.id, { onDelete: "restrict" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("staff_invitations_token_hash_idx").on(table.tokenHash),
    uniqueIndex("staff_invitations_pending_email_idx")
      .on(table.merchantId, table.email)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    index("staff_invitations_merchant_idx").on(table.merchantId, table.id),
    check(
      "staff_invitation_email_valid",
      sql`char_length(${table.email}) between 3 and 254 and ${table.tokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check("staff_invitation_expiry_valid", sql`${table.expiresAt} > ${table.createdAt}`),
    check(
      "staff_invitation_acceptance_valid",
      sql`(${table.acceptedAt} is null) = (${table.acceptedUserId} is null) and (${table.revokedAt} is null or ${table.acceptedAt} is null)`,
    ),
  ],
);

export const invitationAcceptRates = pgTable(
  "invitation_accept_rates",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  },
  (table) => [check("invitation_accept_rate_count_valid", sql`${table.count} >= 0`)],
);
