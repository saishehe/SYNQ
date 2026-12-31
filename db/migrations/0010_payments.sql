-- Wallet payments, refunds and reconciliation. The rules here hold whatever the application does.

-- Who may move money in which direction. A vendor can never debit or credit a wallet:
-- a purchase must be made by the wallet's own holder, and nobody can put money in their own wallet.
CREATE FUNCTION guard_ledger_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account record; tx record; allowed boolean := true;
BEGIN
  SELECT a.kind, w.user_id INTO account FROM ledger_accounts a LEFT JOIN wallets w ON w.id = a.wallet_id WHERE a.id = NEW.account_id;
  SELECT t.kind, t.actor_id, t.reverses_id, u.role_key INTO tx FROM ledger_transactions t JOIN users u ON u.id = t.actor_id WHERE t.id = NEW.transaction_id;
  IF account.kind = 'wallet' AND NEW.amount_paise < 0 THEN
    allowed := (tx.kind = 'purchase' AND tx.actor_id = account.user_id)
      OR (tx.kind = 'correction' AND tx.reverses_id IS NOT NULL AND tx.actor_id <> account.user_id AND tx.role_key IN ('student','super_admin'));
  ELSIF account.kind = 'wallet' THEN
    allowed := tx.kind IN ('refill_cash','refill_swd','refund') AND tx.actor_id <> account.user_id AND tx.role_key IN ('student','super_admin');
  ELSIF account.kind = 'vendor_payable' THEN
    allowed := CASE WHEN NEW.amount_paise > 0 THEN tx.kind = 'purchase' ELSE tx.kind = 'refund' END;
  END IF;
  IF NOT allowed THEN
    RAISE EXCEPTION 'A % by this account cannot change that balance', tx.kind USING ERRCODE = 'check_violation', CONSTRAINT = 'ledger_entry_allowed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_entry BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION guard_ledger_entry();

-- A refund or correction undoes one earlier transaction exactly. reverses_id is unique, so it happens once.
CREATE FUNCTION check_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original text;
BEGIN
  IF NEW.reverses_id IS NULL AND NEW.kind NOT IN ('refund','correction') THEN RETURN NULL; END IF;
  SELECT kind INTO original FROM ledger_transactions WHERE id = NEW.reverses_id;
  IF original IS NULL
    OR NOT ((NEW.kind = 'refund' AND original = 'purchase') OR (NEW.kind = 'correction' AND original IN ('refill_cash','refill_swd'))
      OR (NEW.kind = 'ticket_refund' AND original = 'ticket_sale'))
    OR EXISTS (
      (SELECT account_id, -amount_paise FROM ledger_entries WHERE transaction_id = NEW.reverses_id
       EXCEPT SELECT account_id, amount_paise FROM ledger_entries WHERE transaction_id = NEW.id)
      UNION ALL
      (SELECT account_id, amount_paise FROM ledger_entries WHERE transaction_id = NEW.id
       EXCEPT SELECT account_id, -amount_paise FROM ledger_entries WHERE transaction_id = NEW.reverses_id)) THEN
    RAISE EXCEPTION 'A reversal must undo one earlier transaction exactly' USING ERRCODE = 'check_violation', CONSTRAINT = 'exact_reversal';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER zz_exact_reversal AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_reversal();

-- An order exists only with a payment of the same amount, from that attendee to that stall.
CREATE FUNCTION check_order_paid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ledger_transactions t
    JOIN ledger_entries d ON d.transaction_id = t.id AND d.amount_paise = -NEW.total_paise
    JOIN ledger_accounts da ON da.id = d.account_id JOIN wallets w ON w.id = da.wallet_id AND w.user_id = NEW.attendee_id
    JOIN ledger_entries c ON c.transaction_id = t.id AND c.amount_paise = NEW.total_paise
    JOIN ledger_accounts ca ON ca.id = c.account_id AND ca.vendor_id = NEW.vendor_id
    WHERE t.id = NEW.ledger_transaction_id AND t.kind = 'purchase') THEN
    RAISE EXCEPTION 'Order % does not match its payment', NEW.id USING ERRCODE = 'check_violation', CONSTRAINT = 'order_paid';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_paid AFTER INSERT ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_paid();
CREATE UNIQUE INDEX order_code_per_stall ON orders (vendor_id, code);

CREATE FUNCTION check_order_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed boolean;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  allowed := CASE OLD.status
    WHEN 'paid' THEN NEW.status IN ('ready','collected','refund_requested')
    WHEN 'ready' THEN NEW.status IN ('collected','refund_requested')
    WHEN 'collected' THEN NEW.status = 'refund_requested'
    WHEN 'refund_requested' THEN NEW.status IN ('paid','ready','collected','refunded')
    ELSE false
  END;
  IF NEW.status = 'refunded' AND NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE reverses_id = NEW.ledger_transaction_id) THEN allowed := false; END IF;
  IF NOT allowed THEN
    RAISE EXCEPTION 'A % order cannot become %', OLD.status, NEW.status USING ERRCODE = 'check_violation', CONSTRAINT = 'order_status_change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_status_change BEFORE UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION check_order_status();

-- The stall is told an attempt failed, never why: the reason could reveal the attendee's balance.
ALTER TABLE payment_intents ADD COLUMN refused_at timestamptz;

CREATE TABLE refund_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  reason text NOT NULL,
  previous_status text NOT NULL CHECK (previous_status IN ('paid','ready','collected')),
  requested_by uuid NOT NULL REFERENCES users,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','refused')),
  decided_by uuid REFERENCES users, decided_at timestamptz, decision_note text,
  ledger_transaction_id uuid UNIQUE REFERENCES ledger_transactions,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, vendor_id) REFERENCES orders (id, vendor_id),
  CHECK ((status = 'requested') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((status = 'approved') = (ledger_transaction_id IS NOT NULL)),
  CHECK (decided_by <> requested_by)
);
CREATE UNIQUE INDEX one_open_refund ON refund_requests (order_id) WHERE status = 'requested';
CREATE INDEX refund_requests_vendor_idx ON refund_requests (vendor_id, created_at DESC);

-- Cash that could not be credited, handed back to the person who paid it
ALTER TABLE refills ADD COLUMN returned_at timestamptz, ADD COLUMN returned_by uuid REFERENCES users,
  ADD CHECK ((returned_at IS NULL) = (returned_by IS NULL)),
  ADD CONSTRAINT only_failed_cash_returned CHECK (returned_at IS NULL OR (status = 'failed' AND method = 'cash'));

-- Financial records are kept
REVOKE DELETE ON refund_requests, refills, cash_shifts, payment_intents FROM atmos_app;
REVOKE UPDATE, DELETE ON payment_intent_items, order_items FROM atmos_app;
REVOKE UPDATE ON payment_intents, refills FROM atmos_app;
GRANT UPDATE (attendee_id, status, refused_at) ON payment_intents TO atmos_app;
GRANT UPDATE (wallet_id, status, failure_reason, ledger_transaction_id, returned_at, returned_by, updated_at) ON refills TO atmos_app;
