CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_connection_id" uuid NOT NULL,
	"customer_id" text NOT NULL,
	"last_message_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_connection_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"text" text,
	"attachment_count" integer NOT NULL,
	"conversation_id" uuid
);
--> statement-breakpoint
CREATE TABLE "page_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"page_id" text NOT NULL,
	"page_name" text NOT NULL,
	"app_id" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"last_received_at" timestamp with time zone,
	CONSTRAINT "page_connections_page_id_unique" UNIQUE("page_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_id_page_idx" ON "conversations" USING btree ("id","page_connection_id");--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_page_connection_id_page_connections_id_fk" FOREIGN KEY ("page_connection_id") REFERENCES "public"."page_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_page_connection_id_page_connections_id_fk" FOREIGN KEY ("page_connection_id") REFERENCES "public"."page_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_conversation_id_page_connection_id_conversations_id_page_connection_id_fk" FOREIGN KEY ("conversation_id","page_connection_id") REFERENCES "public"."conversations"("id","page_connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_connections" ADD CONSTRAINT "page_connections_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_page_customer_idx" ON "conversations" USING btree ("page_connection_id","customer_id");--> statement-breakpoint
CREATE INDEX "conversations_page_latest_idx" ON "conversations" USING btree ("page_connection_id","last_message_at");--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_messages_page_mid_idx" ON "inbound_messages" USING btree ("page_connection_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "inbound_messages_pending_idx" ON "inbound_messages" USING btree ("conversation_id","received_at");--> statement-breakpoint
CREATE INDEX "inbound_messages_conversation_sent_idx" ON "inbound_messages" USING btree ("conversation_id","sent_at");--> statement-breakpoint
CREATE INDEX "page_connections_merchant_idx" ON "page_connections" USING btree ("merchant_id");