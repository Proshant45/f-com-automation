CREATE TABLE "outbound_actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"run_id" uuid,
	"author" text NOT NULL,
	"staff_id" text,
	"context_revision" bigint NOT NULL,
	"control_revision" integer NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"provider_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbound_status_valid" CHECK ("outbound_actions"."status" in ('sending','accepted','rejected','uncertain')),
	CONSTRAINT "outbound_author_valid" CHECK ("outbound_actions"."author" in ('staff','agent')),
	CONSTRAINT "outbound_receipt_required" CHECK ("outbound_actions"."status" <> 'accepted' or "outbound_actions"."provider_message_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "response_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"context_revision" bigint NOT NULL,
	"control_revision" integer NOT NULL,
	"status" text NOT NULL,
	"proposal" text,
	"reason" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	CONSTRAINT "response_run_status_valid" CHECK ("response_runs"."status" in ('preparing','ready','blocked','completed'))
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "mode" text DEFAULT 'human' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "assignee_id" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "context_revision" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "control_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "handled_revision" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "last_received_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "pending_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "response_status" text DEFAULT 'automation_disabled' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "accepted_sequence" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "inbound_messages_accepted_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "page_connections" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "outbound_actions" ADD CONSTRAINT "outbound_actions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_actions" ADD CONSTRAINT "outbound_actions_run_id_response_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."response_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_actions" ADD CONSTRAINT "outbound_actions_staff_id_auth_user_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "response_runs" ADD CONSTRAINT "response_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "outbound_actions_run_idx" ON "outbound_actions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "outbound_actions_conversation_idx" ON "outbound_actions" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "response_runs_revision_idx" ON "response_runs" USING btree ("conversation_id","context_revision","control_revision");--> statement-breakpoint
CREATE INDEX "response_runs_status_idx" ON "response_runs" USING btree ("status","deadline_at");--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_assignee_id_auth_user_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversation_mode_valid" CHECK ("conversations"."mode" in ('human', 'ai'));--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversation_revisions_valid" CHECK ("conversations"."context_revision" >= "conversations"."handled_revision" and "conversations"."handled_revision" >= 0 and "conversations"."control_revision" >= 0);
--> statement-breakpoint
-- Preserve existing history without scheduling historical automatic responses.
UPDATE conversations c SET context_revision=r.revision, handled_revision=r.revision,
last_received_at=r.received_at
FROM (SELECT page_connection_id,customer_id,max(accepted_sequence) revision,max(received_at) received_at
FROM inbound_messages GROUP BY page_connection_id,customer_id) r
WHERE c.page_connection_id=r.page_connection_id AND c.customer_id=r.customer_id;
