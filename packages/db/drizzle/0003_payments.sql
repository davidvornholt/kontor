CREATE TYPE "public"."payment_status" AS ENUM('proposed', 'cancelled', 'submitted', 'executed', 'payee_mismatch', 'not_executed', 'outcome_unclear');--> statement-breakpoint
ALTER TYPE "public"."sync_kind" ADD VALUE 'payment';--> statement-breakpoint
CREATE TABLE "payment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"proposed_at" timestamp with time zone NOT NULL,
	"invoice" text NOT NULL,
	"payee_name" text NOT NULL,
	"payee_iban" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"reference" text NOT NULL,
	"from_iban" text NOT NULL,
	"end_to_end_id" text NOT NULL,
	"paid_before_count" integer NOT NULL,
	"last_paid_on" date,
	"status" "payment_status" NOT NULL,
	"approved_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"sync_run_id" uuid,
	"payee_check" jsonb,
	"message" text,
	CONSTRAINT "payment_end_to_end_id_unique" UNIQUE("end_to_end_id"),
	CONSTRAINT "payment_amount_check" CHECK ("payment"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_sync_run_id_sync_run_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_proposed_at_idx" ON "payment" USING btree ("proposed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_unresolved_key" ON "payment" USING btree ("payee_iban","amount_cents","reference") WHERE "payment"."status" in ('proposed', 'submitted', 'outcome_unclear');
--> statement-breakpoint
-- What an agent proposed and David approved never changes, and a status
-- moves only forward: proposed to cancelled or submitted, submitted to an
-- outcome. So no bug can turn a finished payment back into one that may be
-- sent, or send a payment other than the one approved.
CREATE FUNCTION kontor_guard_payment_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.proposed_at, NEW.invoice, NEW.payee_name, NEW.payee_iban, NEW.amount_cents,
      NEW.reference, NEW.from_iban, NEW.end_to_end_id, NEW.paid_before_count, NEW.last_paid_on)
     IS DISTINCT FROM
     (OLD.id, OLD.proposed_at, OLD.invoice, OLD.payee_name, OLD.payee_iban, OLD.amount_cents,
      OLD.reference, OLD.from_iban, OLD.end_to_end_id, OLD.paid_before_count, OLD.last_paid_on) THEN
    RAISE EXCEPTION 'A proposed payment cannot change.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'proposed' AND NEW.status IN ('cancelled', 'submitted'))
    OR (OLD.status = 'submitted' AND NEW.status IN ('executed', 'payee_mismatch', 'not_executed', 'outcome_unclear'))
  ) THEN
    RAISE EXCEPTION 'A payment cannot go from % to %.', OLD.status, NEW.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = OLD.status AND OLD.status <> 'proposed' AND OLD.status <> 'submitted' THEN
    RAISE EXCEPTION 'A finished payment cannot change.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payment_guard BEFORE UPDATE ON payment
  FOR EACH ROW EXECUTE FUNCTION kontor_guard_payment_change();
--> statement-breakpoint
CREATE TRIGGER payment_no_delete BEFORE DELETE ON payment
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER payment_no_truncate BEFORE TRUNCATE ON payment
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
-- The payment door runs as the sync role, which already holds the bank
-- login. The reader role, and so the read-only agent door and the web page,
-- sees no payments.
GRANT SELECT, INSERT, UPDATE ON payment TO kontor_sync;
