CREATE TABLE "merchant_runtime_budget_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ceiling_micro_usd" bigint NOT NULL,
	"previous_max_calls" integer,
	"next_max_calls" integer,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_budget_event_kind_valid" CHECK ("merchant_runtime_budget_events"."kind" in ('installed','call_allowance_raised','halted','invalid_usage')),
	CONSTRAINT "runtime_budget_event_amounts_valid" CHECK ("merchant_runtime_budget_events"."ceiling_micro_usd" > 0 and "merchant_runtime_budget_events"."ceiling_micro_usd" <= 9007199254740991 and char_length("merchant_runtime_budget_events"."reason") between 1 and 500 and (
        ("merchant_runtime_budget_events"."kind" = 'installed' and "merchant_runtime_budget_events"."previous_max_calls" is null and "merchant_runtime_budget_events"."next_max_calls" > 0)
        or ("merchant_runtime_budget_events"."kind" = 'call_allowance_raised' and "merchant_runtime_budget_events"."previous_max_calls" > 0 and "merchant_runtime_budget_events"."next_max_calls" > "merchant_runtime_budget_events"."previous_max_calls")
        or ("merchant_runtime_budget_events"."kind" in ('halted','invalid_usage') and "merchant_runtime_budget_events"."previous_max_calls" > 0 and "merchant_runtime_budget_events"."next_max_calls" = "merchant_runtime_budget_events"."previous_max_calls")
      ) and (
        "merchant_runtime_budget_events"."kind" <> 'invalid_usage' or "merchant_runtime_budget_events"."reason" in ('unknown_reservation','settlement_conflict','settlement_exceeds_reservation')
      ))
);
--> statement-breakpoint
CREATE TABLE "merchant_runtime_budgets" (
	"merchant_id" uuid PRIMARY KEY NOT NULL,
	"ceiling_micro_usd" bigint NOT NULL,
	"non_token_reserve_micro_usd" bigint NOT NULL,
	"max_calls" integer NOT NULL,
	"halted" boolean DEFAULT false NOT NULL,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_budget_ceiling_valid" CHECK ("merchant_runtime_budgets"."ceiling_micro_usd" > 0 and "merchant_runtime_budgets"."ceiling_micro_usd" <= 9007199254740991),
	CONSTRAINT "runtime_budget_reserve_valid" CHECK ("merchant_runtime_budgets"."non_token_reserve_micro_usd" >= 0 and "merchant_runtime_budgets"."non_token_reserve_micro_usd" < "merchant_runtime_budgets"."ceiling_micro_usd" and "merchant_runtime_budgets"."non_token_reserve_micro_usd" <= 9007199254740991),
	CONSTRAINT "runtime_budget_calls_valid" CHECK ("merchant_runtime_budgets"."max_calls" > 0)
);
--> statement-breakpoint
CREATE TABLE "merchant_runtime_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"attempt_key" text NOT NULL,
	"reserved_micro_usd" bigint NOT NULL,
	"charged_micro_usd" bigint NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runtime_reservation_attempt_key_valid" CHECK (char_length("merchant_runtime_reservations"."attempt_key") between 1 and 200),
	CONSTRAINT "runtime_reservation_amount_valid" CHECK ("merchant_runtime_reservations"."reserved_micro_usd" > 0 and "merchant_runtime_reservations"."charged_micro_usd" >= 0 and "merchant_runtime_reservations"."charged_micro_usd" <= "merchant_runtime_reservations"."reserved_micro_usd" and "merchant_runtime_reservations"."reserved_micro_usd" <= 9007199254740991),
	CONSTRAINT "runtime_reservation_unsettled_holds_estimate" CHECK ("merchant_runtime_reservations"."settled" or "merchant_runtime_reservations"."charged_micro_usd" = "merchant_runtime_reservations"."reserved_micro_usd")
);
--> statement-breakpoint
ALTER TABLE "merchant_runtime_budget_events" ADD CONSTRAINT "merchant_runtime_budget_events_merchant_id_merchant_runtime_budgets_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchant_runtime_budgets"("merchant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_runtime_budgets" ADD CONSTRAINT "merchant_runtime_budgets_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_runtime_reservations" ADD CONSTRAINT "merchant_runtime_reservations_merchant_id_merchant_runtime_budgets_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchant_runtime_budgets"("merchant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "merchant_runtime_budget_events_merchant_idx" ON "merchant_runtime_budget_events" USING btree ("merchant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "merchant_runtime_reservations_attempt_idx" ON "merchant_runtime_reservations" USING btree ("merchant_id","attempt_key");--> statement-breakpoint
CREATE INDEX "merchant_runtime_reservations_merchant_idx" ON "merchant_runtime_reservations" USING btree ("merchant_id");