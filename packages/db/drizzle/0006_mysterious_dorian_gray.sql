CREATE TABLE "merchant_creation_rates" (
	"user_id" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "merchant_creation_rate_count_valid" CHECK ("merchant_creation_rates"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "merchant_creation_requests" (
	"user_id" text NOT NULL,
	"action_id" uuid NOT NULL,
	"merchant_id" uuid NOT NULL,
	"merchant_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_creation_requests_user_id_action_id_pk" PRIMARY KEY("user_id","action_id"),
	CONSTRAINT "merchant_creation_name_valid" CHECK (char_length("merchant_creation_requests"."merchant_name") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "merchant_creation_rates" ADD CONSTRAINT "merchant_creation_rates_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_creation_requests" ADD CONSTRAINT "merchant_creation_requests_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_creation_requests" ADD CONSTRAINT "merchant_creation_requests_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "merchant_creation_requests_merchant_idx" ON "merchant_creation_requests" USING btree ("merchant_id");