-- The sync and read-only roles. On prod-1 the NixOS PostgreSQL module
-- creates them as peer-authenticated login roles before this runs, so this
-- block only creates them where they are missing (local development and CI),
-- and then without login.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kontor_sync') THEN
    CREATE ROLE kontor_sync NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kontor_reader') THEN
    CREATE ROLE kontor_reader NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
-- The archive is append-only for everyone, the owner included: a correction
-- is a new row, never a changed one.
CREATE FUNCTION kontor_reject_archive_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The Kontor archive is append-only: % on % is not allowed.', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER sync_run_append_only BEFORE UPDATE OR DELETE ON sync_run
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER sync_run_no_truncate BEFORE TRUNCATE ON sync_run
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER approval_event_append_only BEFORE UPDATE OR DELETE ON approval_event
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER approval_event_no_truncate BEFORE TRUNCATE ON approval_event
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER account_append_only BEFORE UPDATE OR DELETE ON account
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER account_no_truncate BEFORE TRUNCATE ON account
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER balance_observation_append_only BEFORE UPDATE OR DELETE ON balance_observation
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER balance_observation_no_truncate BEFORE TRUNCATE ON balance_observation
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER bank_transaction_append_only BEFORE UPDATE OR DELETE ON bank_transaction
  FOR EACH ROW EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
CREATE TRIGGER bank_transaction_no_truncate BEFORE TRUNCATE ON bank_transaction
  FOR EACH STATEMENT EXECUTE FUNCTION kontor_reject_archive_change();
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kontor_sync, kontor_reader;
--> statement-breakpoint
GRANT SELECT, INSERT ON sync_run, approval_event, account, balance_observation, bank_transaction TO kontor_sync;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON bank_connection TO kontor_sync;
--> statement-breakpoint
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO kontor_sync;
--> statement-breakpoint
-- The agent door's role: the archive, never the bank connection state.
GRANT SELECT ON sync_run, approval_event, account, balance_observation, bank_transaction TO kontor_reader;
