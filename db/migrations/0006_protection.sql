-- updated_at triggers, append-only history, and the limited app role.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'updated_at' LOOP
    EXECUTE format('CREATE TRIGGER touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ledger_transactions','ledger_entries','audit_logs','scan_records'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_change()', t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON %I EXECUTE FUNCTION reject_change()', t);
  END LOOP;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO atmos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO atmos_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO atmos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO atmos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO atmos_app;

-- Insert and read only
REVOKE UPDATE, DELETE ON ledger_transactions, ledger_entries, ledger_accounts, audit_logs, scan_records, orders FROM atmos_app;
GRANT UPDATE (status, updated_at) ON orders TO atmos_app;

-- The app opens and freezes wallets, but only the ledger can change a balance
REVOKE INSERT, UPDATE, DELETE ON wallets FROM atmos_app;
GRANT INSERT (id, user_id) ON wallets TO atmos_app;
GRANT UPDATE (status) ON wallets TO atmos_app;

-- What each role or department may hold changes only through a reviewed seed
REVOKE INSERT, UPDATE, DELETE ON roles, permissions, role_permissions, department_permissions,
  club_grantable_permissions, schema_migrations FROM atmos_app;
