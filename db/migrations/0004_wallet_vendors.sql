-- Double-entry ledger, refills, vendors, payments.
-- Sign convention: positive increases what ATMOS owes (wallets, vendor payables, revenue);
-- negative records the matching cash or receivable. Every transaction sums to zero.
CREATE TABLE vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  stall_code text NOT NULL UNIQUE,
  space_id uuid REFERENCES spaces,
  latitude numeric(9,6), longitude numeric(9,6),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','closed')),
  onboarded_by uuid NOT NULL REFERENCES users,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE vendor_members (
  user_id uuid PRIMARY KEY REFERENCES users,     -- one account belongs to one vendor only
  vendor_id uuid NOT NULL REFERENCES vendors
);
CREATE TRIGGER member_is_vendor BEFORE INSERT OR UPDATE ON vendor_members
  FOR EACH ROW EXECUTE FUNCTION require_user_role('user_id', 'vendor');
CREATE TABLE menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES vendors,
  name text NOT NULL,
  price_paise bigint NOT NULL CHECK (price_paise > 0),
  max_price_paise bigint CHECK (max_price_paise > 0),   -- limit set by Admin
  available boolean NOT NULL DEFAULT true,
  stock integer CHECK (stock >= 0),                      -- empty: not tracked
  low_stock_threshold integer CHECK (low_stock_threshold >= 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, vendor_id),
  CHECK (price_paise <= max_price_paise)
);
CREATE INDEX menu_items_vendor_idx ON menu_items (vendor_id);

CREATE TABLE wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users,
  balance_paise bigint NOT NULL DEFAULT 0 CONSTRAINT no_negative_balance CHECK (balance_paise >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('wallet','vendor_payable','cash_on_hand','swd_receivable','mock_gateway','ticket_revenue')),
  wallet_id uuid UNIQUE REFERENCES wallets,
  vendor_id uuid UNIQUE REFERENCES vendors,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'wallet') = (wallet_id IS NOT NULL)),
  CHECK ((kind = 'vendor_payable') = (vendor_id IS NOT NULL))
);
CREATE UNIQUE INDEX one_system_account ON ledger_accounts (kind) WHERE wallet_id IS NULL AND vendor_id IS NULL;
CREATE TABLE ledger_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('refill_cash','refill_swd','purchase','refund','ticket_sale','ticket_refund','correction')),
  actor_id uuid NOT NULL REFERENCES users,
  reverses_id uuid UNIQUE REFERENCES ledger_transactions,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ledger_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id uuid NOT NULL REFERENCES ledger_transactions,
  account_id uuid NOT NULL REFERENCES ledger_accounts,
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0),
  UNIQUE (transaction_id, account_id)
);
CREATE INDEX ledger_entries_account_idx ON ledger_entries (account_id, id DESC);

-- Balances change only as a result of a ledger entry. The app role cannot write them directly.
CREATE FUNCTION apply_ledger_entry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE wallets w SET balance_paise = balance_paise + NEW.amount_paise
  FROM ledger_accounts a WHERE a.id = NEW.account_id AND w.id = a.wallet_id;
  RETURN NULL;
END $$;
CREATE TRIGGER apply_entry AFTER INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION apply_ledger_entry();

CREATE FUNCTION check_ledger_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tx uuid; total numeric; n integer;
BEGIN
  IF TG_TABLE_NAME = 'ledger_entries' THEN tx := NEW.transaction_id; ELSE tx := NEW.id; END IF;
  SELECT coalesce(sum(amount_paise), 0), count(*) INTO total, n FROM ledger_entries WHERE transaction_id = tx;
  IF total <> 0 OR n < 2 THEN
    RAISE EXCEPTION 'Ledger transaction % does not balance', tx USING ERRCODE = 'check_violation', CONSTRAINT = 'ledger_balanced';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_ledger_balanced();
CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_ledger_balanced();

CREATE TABLE cash_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL REFERENCES users,
  opening_float_paise bigint NOT NULL DEFAULT 0 CHECK (opening_float_paise >= 0),
  counted_paise bigint CHECK (counted_paise >= 0),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CHECK ((closed_at IS NULL) = (counted_paise IS NULL))
);
CREATE UNIQUE INDEX one_open_shift ON cash_shifts (operator_id) WHERE closed_at IS NULL;
-- id is made on the operator's device, so a queued refill can be sent twice but credited once.
CREATE TABLE refills (
  id uuid PRIMARY KEY,
  wallet_id uuid REFERENCES wallets,
  submitted_account text NOT NULL,               -- as entered; may turn out to be invalid
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  method text NOT NULL CHECK (method IN ('cash','swd')),
  operator_id uuid NOT NULL REFERENCES users,
  shift_id uuid REFERENCES cash_shifts,
  receipt_code text UNIQUE,
  captured_offline boolean NOT NULL DEFAULT false,
  captured_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  failure_reason text,
  ledger_transaction_id uuid UNIQUE REFERENCES ledger_transactions,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT swd_never_offline CHECK (method <> 'swd' OR NOT captured_offline),
  CHECK (method <> 'cash' OR (shift_id IS NOT NULL AND receipt_code IS NOT NULL)),
  CHECK ((status = 'succeeded') = (ledger_transaction_id IS NOT NULL)),
  CHECK (status <> 'succeeded' OR wallet_id IS NOT NULL),
  CHECK ((status = 'failed') = (failure_reason IS NOT NULL))
);
CREATE INDEX refills_status_idx ON refills (status, created_at);
CREATE INDEX refills_wallet_idx ON refills (wallet_id);
CREATE FUNCTION check_swd_student_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method = 'swd' AND NOT EXISTS (
    SELECT 1 FROM wallets w JOIN users u ON u.id = w.user_id WHERE w.id = NEW.wallet_id AND u.role_key = 'student') THEN
    RAISE EXCEPTION 'SWD refills are for student wallets only' USING ERRCODE = 'check_violation', CONSTRAINT = 'swd_student_only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER swd_student_only BEFORE INSERT OR UPDATE ON refills FOR EACH ROW EXECUTE FUNCTION check_swd_student_only();

-- A quote. It moves no money and is not an order.
CREATE TABLE payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES vendors,
  attendee_id uuid REFERENCES users,
  origin text NOT NULL CHECK (origin IN ('stall_qr','order_qr')),
  token_hash bytea NOT NULL UNIQUE,
  total_paise bigint NOT NULL CHECK (total_paise > 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','used','expired','cancelled')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, vendor_id)
);
CREATE INDEX payment_intents_vendor_idx ON payment_intents (vendor_id, created_at DESC);
CREATE TABLE payment_intent_items (
  intent_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  name text NOT NULL,
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  PRIMARY KEY (intent_id, menu_item_id),
  FOREIGN KEY (intent_id, vendor_id) REFERENCES payment_intents (id, vendor_id) ON DELETE CASCADE,
  FOREIGN KEY (menu_item_id, vendor_id) REFERENCES menu_items (id, vendor_id)
);
-- An order exists only once it is paid (D1).
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  vendor_id uuid NOT NULL REFERENCES vendors,
  attendee_id uuid NOT NULL REFERENCES users,
  intent_id uuid NOT NULL UNIQUE,
  ledger_transaction_id uuid NOT NULL UNIQUE REFERENCES ledger_transactions,
  total_paise bigint NOT NULL CHECK (total_paise > 0),
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('paid','ready','collected','refund_requested','refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, vendor_id),
  FOREIGN KEY (intent_id, vendor_id) REFERENCES payment_intents (id, vendor_id)
);
CREATE INDEX orders_vendor_idx ON orders (vendor_id, created_at DESC);
CREATE INDEX orders_attendee_idx ON orders (attendee_id, created_at DESC);
CREATE TABLE order_items (
  order_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  name text NOT NULL,
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, menu_item_id),
  FOREIGN KEY (order_id, vendor_id) REFERENCES orders (id, vendor_id),
  FOREIGN KEY (menu_item_id, vendor_id) REFERENCES menu_items (id, vendor_id)
);
CREATE TABLE vendor_schedule_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES vendors ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('open','break','menu','setup','dismantling')),
  note text,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX vendor_schedule_items_idx ON vendor_schedule_items (vendor_id, starts_at);
CREATE TABLE queue_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES vendors,
  level text NOT NULL CHECK (level IN ('low','moderate','high')),
  people_waiting integer CHECK (people_waiting >= 0),
  reported_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX queue_reports_idx ON queue_reports (vendor_id, created_at DESC);
