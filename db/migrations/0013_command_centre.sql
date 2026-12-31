-- The Command Centre reads recent activity by time.
CREATE INDEX scan_records_time_idx ON scan_records (scanned_at);
CREATE INDEX orders_time_idx ON orders (created_at);
CREATE INDEX ledger_transactions_time_idx ON ledger_transactions (created_at);
CREATE INDEX refused_payments_idx ON audit_logs (created_at) WHERE action = 'payment.refused';
CREATE INDEX workflow_tasks_finished_idx ON workflow_tasks (decided_at) WHERE status = 'completed';
