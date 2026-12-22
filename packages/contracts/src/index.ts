import { z } from "zod";

export const readinessSchema = z.object({
  status: z.enum(["ready", "unavailable"]),
  service: z.literal("api"),
  database: z.enum(["connected", "unavailable"]),
});

export type Readiness = z.infer<typeof readinessSchema>;

// A diagnostic job has no customer data and cannot perform commerce actions.
export const checkpointProbeSchema = z.object({ probeId: z.uuid() });
export type CheckpointProbe = z.infer<typeof checkpointProbeSchema>;

export const probeQueue = "system.checkpoint-probe";

export const merchantAccessSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(["owner", "staff"]),
});
export type MerchantAccess = z.infer<typeof merchantAccessSchema>;
export const merchantCreationSchema = z.strictObject({
  actionId: z.uuid(),
  name: z.string().trim().min(1).max(100),
});
export const merchantCreationResultSchema = z.strictObject({
  merchant: merchantAccessSchema,
  replay: z.boolean(),
});
export const registrationStatusSchema = z.strictObject({ available: z.boolean() });
export const accountRegistrationSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  email: z
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
});
export const staffSessionSchema = z.object({
  user: z.object({ id: z.string(), name: z.string(), emailVerified: z.boolean() }),
  merchants: z.array(merchantAccessSchema),
});
export type StaffSession = z.infer<typeof staffSessionSchema>;
export const merchantParamsSchema = z.object({ merchantId: z.uuid() });

export const teamMemberParamsSchema = merchantParamsSchema.extend({
  userId: z.string().min(1).max(128),
});
export const teamQuerySchema = z.strictObject({ cursor: z.string().min(1).max(128).optional() });
export const teamMemberSchema = z.strictObject({
  userId: z.string().min(1).max(128),
  name: z.string(),
  role: z.enum(["owner", "staff"]),
  joinedAt: z.iso.datetime(),
});
export const teamPageSchema = z.strictObject({
  items: z.array(teamMemberSchema),
  nextCursor: z.string().nullable(),
});
export const invitationSchema = z.strictObject({
  invitationId: z.uuid(),
  email: z.email(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export const invitationPageSchema = z.strictObject({
  items: z.array(invitationSchema),
  nextCursor: z.uuid().nullable(),
});
export const invitationCreatedSchema = invitationSchema.extend({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export const pageConnectionSchema = z.object({
  id: z.uuid(),
  pageId: z.string(),
  pageName: z.string(),
  verifiedAt: z.iso.datetime(),
  lastReceivedAt: z.iso.datetime().nullable(),
});
export const pageConnectionsSchema = z.array(pageConnectionSchema);
export const conversationSchema = z.object({
  id: z.uuid(),
  pageName: z.string(),
  customerId: z.string(),
  lastMessageAt: z.iso.datetime(),
  lastActivityAt: z.iso.datetime(),
  previewText: z.string().nullable(),
  previewAuthor: z.enum(["customer", "staff", "agent"]),
  previewAttachmentCount: z.number().int().nonnegative(),
  mode: z.enum(["human", "ai"]),
  assigneeName: z.string().nullable(),
  assignedToMe: z.boolean(),
  needsStaff: z.boolean(),
});
export const conversationListSchema = z.object({
  items: z.array(conversationSchema),
  nextOffset: z.number().int().nonnegative().nullable(),
});
export const messageSchema = z.object({
  id: z.uuid(),
  text: z.string().nullable(),
  attachmentCount: z.number().int().nonnegative(),
  sentAt: z.iso.datetime(),
});
export const messageListSchema = z.object({
  contextRevision: z.number().int().nonnegative(),
  items: z.array(messageSchema),
  nextOffset: z.number().int().nonnegative().nullable(),
});
export const inboxQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
export const conversationFilterSchema = z.enum(["all", "needs_staff", "mine"]);
export const conversationListQuerySchema = inboxQuerySchema.extend({
  filter: conversationFilterSchema.default("all"),
});

export const timelineCursorSchema = z.strictObject({
  at: z.iso.datetime(),
  sequence: z.number().int().nonnegative(),
  id: z.uuid(),
  kind: z.enum(["incoming", "outgoing"]),
});
export const timelineQuerySchema = z.object({
  cursor: z
    .string()
    .min(1)
    .max(600)
    .regex(/^[A-Za-z0-9_-]+$/)
    .transform((encoded, ctx) => {
      try {
        const normalized = encoded.replaceAll("-", "+").replaceAll("_", "/");
        return timelineCursorSchema.parse(
          JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))),
        );
      } catch {
        ctx.addIssue({ code: "custom", message: "Invalid timeline cursor" });
        return z.NEVER;
      }
    })
    .optional(),
});
export const timelineItemSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["incoming", "outgoing"]),
  author: z.enum(["customer", "staff", "agent"]),
  text: z.string().nullable(),
  attachmentCount: z.number().int().nonnegative(),
  status: z.enum(["received", "sending", "accepted", "rejected", "uncertain"]),
  occurredAt: z.iso.datetime(),
  sentAt: z.iso.datetime(),
});
export const timelinePageSchema = z.object({
  contextRevision: z.number().int().nonnegative(),
  items: z.array(timelineItemSchema),
  nextCursor: z.string().nullable(),
});
export type ConversationSummary = z.infer<typeof conversationSchema>;
export type TimelineItem = z.infer<typeof timelineItemSchema>;
export const conversationParamsSchema = merchantParamsSchema.extend({ conversationId: z.uuid() });
export const pageBindingSchema = z.strictObject({
  merchantId: z.uuid(),
  ownerUserId: z.string().min(1).max(128),
});

export const conversationControlSchema = z.object({
  mode: z.enum(["human", "ai"]),
  assigneeId: z.string().nullable(),
  assigneeName: z.string().nullable(),
  isAssignee: z.boolean(),
  canTakeOver: z.boolean(),
  contextRevision: z.number().int().nonnegative(),
  controlRevision: z.number().int().nonnegative(),
  status: z.string(),
  automationReleased: z.boolean(),
  sendingAvailable: z.boolean(),
  windowOpen: z.boolean(),
  replyWindowEndsAt: z.iso.datetime(),
  actions: z.array(
    z.object({
      id: z.uuid(),
      author: z.enum(["staff", "agent"]),
      text: z.string(),
      status: z.enum(["sending", "accepted", "rejected", "uncertain"]),
      createdAt: z.iso.datetime(),
    }),
  ),
});
export const replyResultSchema = z.object({
  actionId: z.uuid(),
  status: z.enum(["accepted", "rejected", "uncertain"]),
});
export const controlCommandSchema = z.strictObject({
  operation: z.enum(["takeover", "handback"]),
  controlRevision: z.number().int().nonnegative(),
});
export const staffReplySchema = z.strictObject({
  actionId: z.uuid(),
  text: z.string().trim().min(1).max(1500),
  contextRevision: z.number().int().nonnegative(),
  controlRevision: z.number().int().nonnegative(),
});

export const reconcileSendSchema = z.discriminatedUnion("status", [
  z.strictObject({
    actionId: z.uuid(),
    status: z.literal("accepted"),
    providerMessageId: z.string().min(1).max(512),
  }),
  z.strictObject({ actionId: z.uuid(), status: z.literal("rejected") }),
]);
