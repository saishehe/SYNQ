-- Fest days, tickets, pro-show claims, passes, gates, scans.
CREATE TABLE fest_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL UNIQUE,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  is_demo boolean NOT NULL DEFAULT false,
  CHECK (ends_at > starts_at),
  EXCLUDE USING gist (tstzrange(starts_at, ends_at) WITH &&)
);

CREATE TABLE ticket_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  price_paise bigint CHECK (price_paise >= 0),
  quantity integer CHECK (quantity >= 0),
  sold integer NOT NULL DEFAULT 0 CHECK (sold >= 0),
  transferable boolean NOT NULL DEFAULT false,
  refund_cutoff_hours integer NOT NULL DEFAULT 48 CHECK (refund_cutoff_hours >= 0),
  on_sale boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT not_oversold CHECK (sold <= quantity),
  CHECK (NOT on_sale OR (price_paise IS NOT NULL AND quantity IS NOT NULL))
);
CREATE TABLE ticket_entitlements (
  ticket_type_id uuid NOT NULL REFERENCES ticket_types ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('campus','general_events','proshows')),
  PRIMARY KEY (ticket_type_id, scope)
);
-- Gold and student places are separate pools that together fit the venue.
CREATE TABLE proshow_allocations (
  event_id uuid PRIMARY KEY,
  event_kind text NOT NULL DEFAULT 'proshow' CHECK (event_kind = 'proshow'),
  venue_limit integer NOT NULL CHECK (venue_limit > 0),
  gold_quota integer NOT NULL CHECK (gold_quota >= 0),
  gold_reserved integer NOT NULL DEFAULT 0 CHECK (gold_reserved >= 0),
  student_quota integer NOT NULL CHECK (student_quota >= 0),
  student_claimed integer NOT NULL DEFAULT 0 CHECK (student_claimed >= 0),
  FOREIGN KEY (event_id, event_kind) REFERENCES events (id, kind),
  CHECK (gold_quota + student_quota <= venue_limit),
  CONSTRAINT gold_not_oversold CHECK (gold_reserved <= gold_quota),
  CONSTRAINT claims_not_oversold CHECK (student_claimed <= student_quota)
);
CREATE TABLE proshow_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES proshow_allocations,
  user_id uuid NOT NULL REFERENCES users,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_active_claim ON proshow_claims (user_id, event_id) WHERE status = 'active';
CREATE TRIGGER claimant_is_student BEFORE INSERT OR UPDATE OF user_id ON proshow_claims
  FOR EACH ROW EXECUTE FUNCTION require_user_role('user_id', 'student');

CREATE TABLE guest_profiles (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  category text NOT NULL DEFAULT 'visitor' CHECK (category IN ('visitor','performer','artist','vip')),
  organisation text
);
CREATE TABLE guest_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  name text NOT NULL, email text NOT NULL,
  category text NOT NULL CHECK (category IN ('performer','artist','vip','visitor')),
  event_id uuid REFERENCES events,
  invited_by uuid NOT NULL REFERENCES users,
  accepted_by uuid REFERENCES users,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL))
);
CREATE TABLE group_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('group','school')),
  name text NOT NULL,
  leader_id uuid NOT NULL REFERENCES users,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','confirmed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Name only: contact details stay with the leader, since members may be minors.
CREATE TABLE group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES group_bookings,
  full_name text NOT NULL,
  initials text NOT NULL CHECK (length(initials) BETWEEN 1 AND 4),
  user_id uuid REFERENCES users,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX group_members_group_idx ON group_members (group_id);
CREATE TABLE ticket_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id uuid NOT NULL REFERENCES users,
  group_id uuid REFERENCES group_bookings,
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','expired','cancelled','refunded')),
  mock_payment_ref text UNIQUE,
  expires_at timestamptz NOT NULL,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'paid' OR (paid_at IS NOT NULL AND mock_payment_ref IS NOT NULL))
);
CREATE INDEX ticket_orders_buyer_idx ON ticket_orders (buyer_id);
CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES ticket_orders,
  ticket_type_id uuid NOT NULL REFERENCES ticket_types,
  holder_id uuid REFERENCES users,
  group_member_id uuid REFERENCES group_members,
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','active','cancelled','refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(holder_id, group_member_id) = 1)
);
CREATE INDEX tickets_order_idx ON tickets (order_id);
CREATE INDEX tickets_holder_idx ON tickets (holder_id);
CREATE UNIQUE INDEX one_ticket_per_member ON tickets (group_member_id) WHERE status IN ('reserved','active');

CREATE TABLE gates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  latitude numeric(9,6), longitude numeric(9,6),
  verified_by text, verified_at timestamptz,
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('open','closed')),
  congestion_scans_per_minute integer CHECK (congestion_scans_per_minute > 0),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((verified_by IS NULL) = (verified_at IS NULL))
);
CREATE TABLE scanner_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id uuid NOT NULL REFERENCES gates,
  name text NOT NULL,
  UNIQUE (gate_id, name), UNIQUE (id, gate_id)
);
CREATE TABLE entry_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  max_entries integer NOT NULL DEFAULT 1 CHECK (max_entries BETWEEN 1 AND 100),
  reentry_allowed boolean NOT NULL DEFAULT false,
  min_gap_minutes integer NOT NULL DEFAULT 0 CHECK (min_gap_minutes >= 0),
  configured_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reentry_is_explicit CHECK (reentry_allowed OR max_entries = 1)
);
CREATE TABLE entry_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_id uuid NOT NULL REFERENCES gates,
  fest_day_id uuid NOT NULL REFERENCES fest_days,
  event_id uuid REFERENCES events,
  opens_at timestamptz NOT NULL, closes_at timestamptz NOT NULL,
  CHECK (closes_at > opens_at), UNIQUE (id, gate_id)
);
CREATE INDEX entry_windows_day_idx ON entry_windows (fest_day_id, gate_id);

-- Public keys only. The private key is an environment secret and never enters the database.
CREATE TABLE signing_keys (
  version integer PRIMARY KEY CHECK (version > 0),
  algorithm text NOT NULL DEFAULT 'Ed25519' CHECK (algorithm = 'Ed25519'),
  public_key bytea NOT NULL UNIQUE CHECK (length(public_key) = 32),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired','revoked')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_active_signing_key ON signing_keys (status) WHERE status = 'active';

CREATE TABLE passes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fest_day_id uuid NOT NULL REFERENCES fest_days,
  event_id uuid REFERENCES events,              -- empty: campus entry
  owner_id uuid REFERENCES users,
  group_member_id uuid REFERENCES group_members,
  -- What entitles the holder; all empty: student registration
  ticket_id uuid REFERENCES tickets,
  claim_id uuid REFERENCES proshow_claims,
  invitation_id uuid REFERENCES guest_invitations,
  category text NOT NULL CHECK (category IN ('student','silver','gold','performer','artist','vip','visitor')),
  entry_policy_id uuid NOT NULL REFERENCES entry_policies,
  key_version integer REFERENCES signing_keys,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  revoked_reason text, revoked_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_until > valid_from),
  CHECK (num_nonnulls(owner_id, group_member_id) = 1),
  CHECK (num_nonnulls(ticket_id, claim_id, invitation_id) <= 1),
  CHECK (num_nonnulls(ticket_id, claim_id, invitation_id) = 1 OR (category = 'student' AND event_id IS NULL)),
  CHECK (claim_id IS NULL OR event_id IS NOT NULL),
  CHECK (category <> 'silver' OR event_id IS NULL)
);
CREATE UNIQUE INDEX one_pass_per_source_day ON passes
  (fest_day_id, event_id, owner_id, group_member_id, ticket_id, claim_id, invitation_id) NULLS NOT DISTINCT
  WHERE status = 'active';
CREATE INDEX passes_owner_idx ON passes (owner_id);
CREATE INDEX passes_member_idx ON passes (group_member_id);
CREATE TABLE pass_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_id uuid NOT NULL REFERENCES passes,
  held_by uuid NOT NULL REFERENCES users,
  public_key bytea NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT now(),
  deactivated_at timestamptz
);
CREATE UNIQUE INDEX one_active_device ON pass_devices (pass_id) WHERE deactivated_at IS NULL;
CREATE TABLE pass_gate_permissions (
  pass_id uuid NOT NULL REFERENCES passes ON DELETE CASCADE,
  entry_window_id uuid NOT NULL,
  gate_id uuid NOT NULL,
  scanner_group_id uuid NOT NULL,
  PRIMARY KEY (pass_id, entry_window_id, scanner_group_id),
  FOREIGN KEY (entry_window_id, gate_id) REFERENCES entry_windows (id, gate_id),
  FOREIGN KEY (scanner_group_id, gate_id) REFERENCES scanner_groups (id, gate_id)
);
CREATE INDEX pass_gate_permissions_gate_idx ON pass_gate_permissions (gate_id, scanner_group_id);

CREATE TABLE scanner_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  credential_hash bytea NOT NULL UNIQUE,
  registered_by uuid NOT NULL REFERENCES users,
  lease_expires_at timestamptz NOT NULL,
  last_sync_at timestamptz, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE guard_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guard_id uuid NOT NULL REFERENCES users,
  scanner_group_id uuid NOT NULL REFERENCES scanner_groups,
  during tstzrange NOT NULL CHECK (NOT isempty(during)),
  assigned_by uuid NOT NULL REFERENCES users,
  cancelled_at timestamptz,
  EXCLUDE USING gist (guard_id WITH =, during WITH &&) WHERE (cancelled_at IS NULL)
);
CREATE TRIGGER assignee_is_guard BEFORE INSERT OR UPDATE OF guard_id ON guard_assignments
  FOR EACH ROW EXECUTE FUNCTION require_user_role('guard_id', 'guard');
CREATE TABLE gate_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scanner_group_id uuid NOT NULL REFERENCES scanner_groups,
  fest_day_id uuid NOT NULL REFERENCES fest_days,
  version integer NOT NULL CHECK (version > 0),
  pass_count integer NOT NULL CHECK (pass_count >= 0),
  key_version integer NOT NULL REFERENCES signing_keys,
  signature bytea NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scanner_group_id, fest_day_id, version)
);
-- scan_id is made on the scanning device; its primary key is what makes re-sending harmless.
CREATE TABLE scan_records (
  scan_id uuid PRIMARY KEY,
  presented_pass_id uuid,                       -- as read, may not exist
  pass_id uuid REFERENCES passes,
  device_id uuid NOT NULL REFERENCES scanner_devices,
  guard_id uuid NOT NULL REFERENCES users,
  scanner_group_id uuid NOT NULL REFERENCES scanner_groups,
  entry_window_id uuid REFERENCES entry_windows,
  manifest_id uuid REFERENCES gate_manifests,
  accepted boolean NOT NULL,
  reason text CHECK (reason IN ('malformed','unknown_key','bad_signature','token_expired','pass_expired','wrong_day',
    'wrong_event','not_on_list','revoked','wrong_gate','entry_limit','too_soon','manual_entry')),
  captured_offline boolean NOT NULL,
  scanned_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT accepted OR pass_id IS NOT NULL),
  CHECK (accepted OR reason IS NOT NULL)
);
CREATE INDEX scan_records_pass_idx ON scan_records (pass_id, scanned_at) WHERE accepted;
CREATE INDEX scan_records_group_idx ON scan_records (scanner_group_id, scanned_at);
CREATE TABLE scan_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_id uuid NOT NULL REFERENCES passes,
  first_scan_id uuid NOT NULL REFERENCES scan_records,
  second_scan_id uuid NOT NULL REFERENCES scan_records,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolved_by uuid REFERENCES users, resolution text, resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (first_scan_id, second_scan_id),
  CHECK (first_scan_id <> second_scan_id),
  CHECK (status = 'open' OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);
