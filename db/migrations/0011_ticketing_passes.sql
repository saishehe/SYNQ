-- Ticket sales, group bookings, invitations, pass issue and scanning rules.

-- ---- Tickets
ALTER TABLE ticket_orders ADD COLUMN reference text UNIQUE;
UPDATE ticket_orders SET reference = 'T-' || upper(substr(replace(id::text, '-', ''), 1, 8));
ALTER TABLE ticket_orders ALTER COLUMN reference SET NOT NULL;
ALTER TABLE group_bookings ADD COLUMN join_code text UNIQUE;
UPDATE group_bookings SET join_code = replace(gen_random_uuid()::text, '-', '');
ALTER TABLE group_bookings ALTER COLUMN join_code SET NOT NULL;
CREATE UNIQUE INDEX one_membership_per_group ON group_members (group_id, user_id) WHERE status <> 'cancelled';

-- One ledger transaction per ticket, so one member of a group can be refunded alone.
ALTER TABLE tickets ADD COLUMN ledger_transaction_id uuid UNIQUE REFERENCES ledger_transactions,
  ADD COLUMN cancelled_by uuid REFERENCES users, ADD COLUMN cancel_reason text;
CREATE UNIQUE INDEX one_ticket_per_holder ON tickets (holder_id) WHERE status IN ('reserved','active');

-- sold is counted here, so no code path can sell a ticket without counting it.
CREATE FUNCTION count_tickets() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE was boolean := false; is_now boolean := NEW.status IN ('reserved','active');
BEGIN
  IF TG_OP = 'UPDATE' THEN
    was := OLD.status IN ('reserved','active');
    IF NEW.status <> OLD.status AND NOT ((OLD.status = 'reserved' AND NEW.status IN ('active','cancelled')) OR (OLD.status = 'active' AND NEW.status IN ('cancelled','refunded'))) THEN
      RAISE EXCEPTION 'A % ticket cannot become %', OLD.status, NEW.status USING ERRCODE = 'check_violation', CONSTRAINT = 'ticket_status_change';
    END IF;
  END IF;
  IF was <> is_now THEN
    UPDATE ticket_types SET sold = sold + CASE WHEN is_now THEN 1 ELSE -1 END WHERE id = NEW.ticket_type_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER count_tickets AFTER INSERT OR UPDATE OF status ON tickets FOR EACH ROW EXECUTE FUNCTION count_tickets();

-- Every live Gold ticket holds a place in every Gold show still to come, so students can never take it.
CREATE FUNCTION gold_places(show uuid, reserved integer) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN e.ends_at <= now() THEN reserved
    WHEN e.gold_eligible AND e.status NOT IN ('cancelled','completed') THEN (SELECT count(*)::int FROM tickets t
      JOIN ticket_entitlements x ON x.ticket_type_id = t.ticket_type_id AND x.scope = 'proshows' WHERE t.status IN ('reserved','active'))
    ELSE 0 END
  FROM events e WHERE e.id = show
$$;
CREATE FUNCTION set_gold_places() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.gold_reserved := coalesce(gold_places(NEW.event_id, NEW.gold_reserved), 0); RETURN NEW; END $$;
CREATE TRIGGER gold_places BEFORE INSERT OR UPDATE ON proshow_allocations FOR EACH ROW EXECUTE FUNCTION set_gold_places();
CREATE FUNCTION refresh_gold_places() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Locked in one order, so two sales cannot block each other. The update itself recounts.
  PERFORM 1 FROM proshow_allocations ORDER BY event_id FOR UPDATE;
  UPDATE proshow_allocations a SET gold_reserved = gold_reserved WHERE gold_reserved IS DISTINCT FROM gold_places(a.event_id, a.gold_reserved);
  RETURN NULL;
END $$;
CREATE TRIGGER refresh_gold_places AFTER INSERT OR UPDATE OF status ON tickets FOR EACH STATEMENT EXECUTE FUNCTION refresh_gold_places();
CREATE TRIGGER refresh_gold_places AFTER UPDATE OF gold_eligible, status, ends_at ON events FOR EACH STATEMENT EXECUTE FUNCTION refresh_gold_places();

-- A paid ticket has its own matching sale; a refunded one has the reversal.
CREATE FUNCTION check_ticket_paid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.unit_price_paise > 0 AND NEW.status = 'active' AND NOT EXISTS (
    SELECT 1 FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id AND e.amount_paise = NEW.unit_price_paise
    JOIN ledger_accounts a ON a.id = e.account_id AND a.kind = 'ticket_revenue'
    WHERE t.id = NEW.ledger_transaction_id AND t.kind = 'ticket_sale') THEN
    RAISE EXCEPTION 'Ticket % has not been paid for', NEW.id USING ERRCODE = 'check_violation', CONSTRAINT = 'ticket_paid';
  END IF;
  IF NEW.unit_price_paise > 0 AND NEW.status = 'refunded'
    AND NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE reverses_id = NEW.ledger_transaction_id AND kind = 'ticket_refund') THEN
    RAISE EXCEPTION 'Ticket % has no refund', NEW.id USING ERRCODE = 'check_violation', CONSTRAINT = 'ticket_paid';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ticket_paid AFTER INSERT OR UPDATE OF status ON tickets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_ticket_paid();

-- ---- Invitations: valid on the days the inviter chose, and for one pro-show at most
ALTER TABLE guest_invitations ADD COLUMN needs_accommodation boolean NOT NULL DEFAULT false, ADD COLUMN note text;
CREATE TABLE invitation_days (
  invitation_id uuid NOT NULL REFERENCES guest_invitations ON DELETE CASCADE,
  fest_day_id uuid NOT NULL REFERENCES fest_days,
  PRIMARY KEY (invitation_id, fest_day_id)
);

-- ---- Entry rules: DOSH chooses which policy applies to whom. No row means one entry.
CREATE TABLE entry_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid REFERENCES events,   -- empty: campus entry
  category text CHECK (category IN ('student','silver','gold','performer','artist','vip','visitor')), -- empty: everyone
  policy_id uuid NOT NULL REFERENCES entry_policies,
  set_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (event_id, category)
);
-- A rule for one category wins over a rule for everyone. A campus rule never applies to a pro-show.
CREATE FUNCTION policy_for(event uuid, kind text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT policy_id FROM entry_rules r WHERE r.event_id IS NOT DISTINCT FROM event AND (r.category = kind OR r.category IS NULL) ORDER BY r.category IS NULL LIMIT 1),
    (SELECT id FROM entry_policies WHERE name = 'Single entry'))
$$;

-- ---- Passes
-- What entitles the holder, and what it admits to. Together they identify a pass.
ALTER TABLE passes
  ADD COLUMN source_id uuid GENERATED ALWAYS AS (coalesce(ticket_id, claim_id, invitation_id, owner_id)) STORED,
  ADD COLUMN scope_id uuid GENERATED ALWAYS AS (coalesce(event_id, fest_day_id)) STORED;
CREATE UNIQUE INDEX one_live_pass ON passes (source_id, scope_id) WHERE status = 'active';
CREATE INDEX passes_source_idx ON passes (source_id, scope_id);

-- Nothing filled this table. A pass follows its gate's categories and windows, and can also be limited to chosen scanner groups.
DROP TABLE pass_gate_permissions;
CREATE TABLE pass_scanner_groups (
  pass_id uuid NOT NULL REFERENCES passes,
  scanner_group_id uuid NOT NULL REFERENCES scanner_groups,
  PRIMARY KEY (pass_id, scanner_group_id)
);

/* The one definition of who may have which pass. Issuing and scanning both read it. */
CREATE VIEW pass_entitlements AS
WITH live_tickets AS (
  SELECT t.id, t.ticket_type_id, k.key AS category, t.holder_id, t.group_member_id FROM tickets t JOIN ticket_types k ON k.id = t.ticket_type_id
  LEFT JOIN users u ON u.id = t.holder_id LEFT JOIN group_members m ON m.id = t.group_member_id
  WHERE t.status = 'active' AND coalesce(u.status, 'active') = 'active' AND coalesce(m.status, 'approved') = 'approved'
), shows AS (
  SELECT e.id, e.gold_eligible, d.id AS day, d.starts_at, e.ends_at FROM events e
  JOIN fest_days d ON e.starts_at >= d.starts_at AND e.starts_at < d.ends_at WHERE e.kind = 'proshow' AND e.status = 'published'
)
SELECT u.id AS source_id, d.id AS scope_id, d.id AS fest_day_id, NULL::uuid AS event_id, u.id AS owner_id, NULL::uuid AS group_member_id,
  NULL::uuid AS ticket_id, NULL::uuid AS claim_id, NULL::uuid AS invitation_id, 'student'::text AS category, d.starts_at AS valid_from, d.ends_at AS valid_until
FROM users u CROSS JOIN fest_days d WHERE u.role_key = 'student' AND u.status = 'active'
UNION ALL
SELECT t.id, d.id, d.id, NULL, t.holder_id, t.group_member_id, t.id, NULL, NULL, t.category, d.starts_at, d.ends_at
FROM live_tickets t JOIN ticket_entitlements x ON x.ticket_type_id = t.ticket_type_id AND x.scope = 'campus' CROSS JOIN fest_days d
UNION ALL
SELECT t.id, s.id, s.day, s.id, t.holder_id, t.group_member_id, t.id, NULL, NULL, t.category, s.starts_at, s.ends_at
FROM live_tickets t JOIN ticket_entitlements x ON x.ticket_type_id = t.ticket_type_id AND x.scope = 'proshows'
JOIN shows s ON s.gold_eligible JOIN proshow_allocations a ON a.event_id = s.id
UNION ALL
SELECT c.id, s.id, s.day, s.id, c.user_id, NULL, NULL, c.id, NULL, 'student', s.starts_at, s.ends_at
FROM proshow_claims c JOIN users u ON u.id = c.user_id AND u.status = 'active' JOIN shows s ON s.id = c.event_id WHERE c.status = 'active'
UNION ALL
SELECT i.id, d.id, d.id, NULL, i.accepted_by, NULL, NULL, NULL, i.id, i.category, d.starts_at, d.ends_at
FROM guest_invitations i JOIN users u ON u.id = i.accepted_by AND u.status = 'active' JOIN invitation_days x ON x.invitation_id = i.id
JOIN fest_days d ON d.id = x.fest_day_id WHERE i.revoked_at IS NULL
UNION ALL
SELECT i.id, s.id, s.day, s.id, i.accepted_by, NULL, NULL, NULL, i.id, i.category, s.starts_at, s.ends_at
FROM guest_invitations i JOIN users u ON u.id = i.accepted_by AND u.status = 'active' JOIN shows s ON s.id = i.event_id WHERE i.revoked_at IS NULL;

-- A revision number only goes up, so an older phone's certificate can never become current again.
CREATE FUNCTION check_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revision < OLD.revision THEN
    RAISE EXCEPTION 'A pass revision cannot go back' USING ERRCODE = 'check_violation', CONSTRAINT = 'revision_increases';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revision_increases BEFORE UPDATE OF revision ON passes FOR EACH ROW EXECUTE FUNCTION check_revision();

-- ---- Scans
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'scan_records'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%malformed%';
  EXECUTE format('ALTER TABLE scan_records DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE scan_records ADD CONSTRAINT scan_reason CHECK (reason IN ('malformed','unknown_key','bad_signature','token_expired','pass_expired','wrong_day',
  'wrong_event','not_on_list','revoked','superseded','wrong_gate','gate_closed','outside_hours','entry_limit','too_soon','manual_entry'));

-- ---- What the app may change
REVOKE DELETE ON passes, pass_devices, tickets, ticket_orders, guest_invitations, group_bookings, group_members, scanner_devices FROM atmos_app;
REVOKE UPDATE ON passes, pass_devices, tickets, ticket_types FROM atmos_app;
GRANT UPDATE (status, revoked_reason, revoked_by, revision, key_version, entry_policy_id, updated_at) ON passes TO atmos_app;
GRANT UPDATE (deactivated_at) ON pass_devices TO atmos_app;
GRANT UPDATE (status, ledger_transaction_id, cancelled_by, cancel_reason, updated_at) ON tickets TO atmos_app;
GRANT UPDATE (price_paise, quantity, sold, on_sale, refund_cutoff_hours, updated_at) ON ticket_types TO atmos_app;
REVOKE INSERT, DELETE ON ticket_types, ticket_entitlements FROM atmos_app;
REVOKE UPDATE ON ticket_entitlements FROM atmos_app;
REVOKE UPDATE, DELETE ON signing_keys FROM atmos_app;
GRANT UPDATE (status) ON signing_keys TO atmos_app;
REVOKE INSERT, UPDATE, DELETE ON pass_entitlements FROM atmos_app;
