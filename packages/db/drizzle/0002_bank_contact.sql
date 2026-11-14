ALTER TYPE "public"."approval_event_kind" ADD VALUE 'outcome_unclear';--> statement-breakpoint
CREATE TABLE "bank_contact" (
	"id" uuid PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER bank_contact_append_only BEFORE UPDATE OR DELETE ON bank_contact
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER bank_contact_no_truncate BEFORE TRUNCATE ON bank_contact
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
GRANT SELECT, INSERT ON bank_contact TO kontor_sync;
--> statement-breakpoint
GRANT SELECT ON bank_contact TO kontor_reader;
