CREATE TYPE "public"."approval_event_kind" AS ENUM('approved', 'confirmed', 'sca_requested', 'bank_rejected');--> statement-breakpoint
CREATE TYPE "public"."statement_format" AS ENUM('camt', 'mt940');--> statement-breakpoint
CREATE TYPE "public"."sync_kind" AS ENUM('sync', 'login');--> statement-breakpoint
CREATE TYPE "public"."sync_outcome" AS ENUM('ok', 'skipped', 'approval_required', 'bank_rejected', 'error');--> statement-breakpoint
CREATE TABLE "account" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "account_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"iban" text NOT NULL,
	"bic" text,
	"account_number" text NOT NULL,
	"sub_account" text,
	"bank_code" text NOT NULL,
	"holder" text,
	"product" text,
	"currency" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_sync_run_id" uuid NOT NULL,
	CONSTRAINT "account_iban_unique" UNIQUE("iban")
);
--> statement-breakpoint
CREATE TABLE "approval_event" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" "approval_event_kind" NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"sync_run_id" uuid NOT NULL,
	"detail" text
);
--> statement-breakpoint
CREATE TABLE "balance_observation" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "balance_observation_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"account_id" integer NOT NULL,
	"sync_run_id" uuid NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"balance_date" date NOT NULL,
	"booked_cents" bigint NOT NULL,
	"available_cents" bigint,
	"credit_limit_cents" bigint,
	"currency" text NOT NULL,
	CONSTRAINT "balance_observation_value_key" UNIQUE NULLS NOT DISTINCT("account_id","balance_date","booked_cents","available_cents","credit_limit_cents")
);
--> statement-breakpoint
CREATE TABLE "bank_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"banking_information" jsonb NOT NULL,
	"tan_method_id" integer,
	"tan_media_name" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bank_connection_single_row" CHECK ("bank_connection"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "bank_transaction" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bank_transaction_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"account_id" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"occurrence" smallint NOT NULL,
	"booking_date" date NOT NULL,
	"value_date" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"counterparty_name" text,
	"counterparty_iban" text,
	"counterparty_bic" text,
	"remittance" text,
	"end_to_end_reference" text,
	"mandate_reference" text,
	"creditor_id" text,
	"bank_reference" text,
	"customer_reference" text,
	"booking_text" text,
	"transaction_code" text,
	"source_format" "statement_format" NOT NULL,
	"raw" jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_run_id" uuid NOT NULL,
	CONSTRAINT "bank_transaction_identity_key" UNIQUE("account_id","fingerprint","occurrence"),
	CONSTRAINT "bank_transaction_occurrence_check" CHECK ("bank_transaction"."occurrence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sync_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "sync_kind" NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"outcome" "sync_outcome" NOT NULL,
	"message" text,
	"bank_answers" jsonb,
	"accounts_read" integer DEFAULT 0 NOT NULL,
	"transactions_fetched" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_first_sync_run_id_sync_run_id_fk" FOREIGN KEY ("first_sync_run_id") REFERENCES "public"."sync_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_event" ADD CONSTRAINT "approval_event_sync_run_id_sync_run_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_observation" ADD CONSTRAINT "balance_observation_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_observation" ADD CONSTRAINT "balance_observation_sync_run_id_sync_run_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transaction" ADD CONSTRAINT "bank_transaction_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transaction" ADD CONSTRAINT "bank_transaction_sync_run_id_sync_run_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_event_occurred_at_idx" ON "approval_event" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "balance_observation_account_idx" ON "balance_observation" USING btree ("account_id","observed_at");--> statement-breakpoint
CREATE INDEX "bank_transaction_booking_idx" ON "bank_transaction" USING btree ("account_id","booking_date");--> statement-breakpoint
CREATE INDEX "sync_run_finished_at_idx" ON "sync_run" USING btree ("finished_at");