-- Campus, venues, events, bookings, resources, accommodation.
CREATE TABLE buildings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  osm_type text CHECK (osm_type IN ('node','way','relation')),
  osm_id bigint,
  floors smallint CHECK (floors > 0),
  latitude numeric(9,6), longitude numeric(9,6),
  public boolean NOT NULL DEFAULT false,
  verified_by text, verified_at timestamptz,   -- both empty means unverified (D10)
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (osm_type, osm_id),
  CHECK ((verified_by IS NULL) = (verified_at IS NULL))
);
-- One table for every bookable place, so one constraint prevents every double booking.
CREATE TABLE spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid REFERENCES buildings,
  kind text NOT NULL CHECK (kind IN ('room','auditorium','ground','other')),
  name text NOT NULL,
  floor smallint,
  capacity integer CHECK (capacity > 0),
  active boolean NOT NULL DEFAULT true,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (building_id, name)
);

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('general','cultural','proshow')),
  club_id uuid REFERENCES clubs,
  department_id uuid REFERENCES departments,
  created_by uuid NOT NULL REFERENCES users,
  title text NOT NULL CHECK (btrim(title) <> ''),
  description text,
  poster_id uuid REFERENCES attachments ON DELETE SET NULL,
  starts_at timestamptz, ends_at timestamptz,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','changes_requested','approved','published','cancelled','completed')),
  revision integer NOT NULL DEFAULT 1,
  needs_auditorium boolean NOT NULL DEFAULT false,
  needs_resources boolean NOT NULL DEFAULT false,
  needs_wallet boolean NOT NULL DEFAULT false,
  gold_eligible boolean NOT NULL DEFAULT false,
  approved_by uuid REFERENCES users,
  published_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, kind),
  CHECK (num_nonnulls(club_id, department_id) = 1),
  CHECK (ends_at > starts_at),
  CHECK (NOT gold_eligible OR kind = 'proshow'),
  CHECK (status NOT IN ('approved','published') OR approved_by IS NOT NULL),
  CHECK (status <> 'published' OR (starts_at IS NOT NULL AND ends_at IS NOT NULL AND published_at IS NOT NULL))
);
CREATE INDEX events_public_idx ON events (starts_at) WHERE status = 'published';
CREATE INDEX events_club_idx ON events (club_id);
CREATE TABLE event_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('venue','equipment','security','gate','eligibility','other')),
  details text NOT NULL,
  quantity integer CHECK (quantity > 0)
);
CREATE INDEX event_requirements_event_idx ON event_requirements (event_id);
CREATE TABLE event_schedule_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('performance','rehearsal','setup','dismantling','artist','other')),
  title text NOT NULL,
  space_id uuid REFERENCES spaces,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX event_schedule_items_event_idx ON event_schedule_items (event_id, starts_at);
CREATE TABLE performers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, bio text,
  image_id uuid REFERENCES attachments ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false
);
CREATE TABLE event_performers (
  event_id uuid NOT NULL REFERENCES events ON DELETE CASCADE,
  performer_id uuid NOT NULL REFERENCES performers,
  arrives_at timestamptz, departs_at timestamptz,
  PRIMARY KEY (event_id, performer_id),
  CHECK (departs_at > arrives_at)
);
-- Saving an event reserves nothing and grants no entry.
CREATE TABLE personal_schedule_items (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events ON DELETE CASCADE,
  remind_minutes_before integer CHECK (remind_minutes_before BETWEEN 0 AND 1440),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);
CREATE TABLE favourites (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  club_id uuid REFERENCES clubs ON DELETE CASCADE,
  event_id uuid REFERENCES events ON DELETE CASCADE,
  CHECK (num_nonnulls(club_id, event_id) = 1),
  UNIQUE NULLS NOT DISTINCT (user_id, club_id, event_id)
);

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces,
  event_id uuid REFERENCES events,
  requested_by uuid NOT NULL REFERENCES users,
  department_id uuid REFERENCES departments,
  club_id uuid REFERENCES clubs,
  purpose text NOT NULL,
  during tstzrange NOT NULL,
  headcount integer NOT NULL CHECK (headcount > 0),
  equipment text,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','held','confirmed','rejected','cancelled','released')),
  decided_by uuid REFERENCES users,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT isempty(during) AND lower(during) IS NOT NULL AND upper(during) IS NOT NULL
         AND lower_inc(during) AND NOT upper_inc(during)),
  CHECK (num_nonnulls(department_id, club_id) <= 1),
  CHECK (status NOT IN ('confirmed','rejected') OR decided_by IS NOT NULL),
  CONSTRAINT no_double_booking EXCLUDE USING gist (space_id WITH =, during WITH &&)
    WHERE (status IN ('held','confirmed'))
);
CREATE INDEX reservations_status_idx ON reservations (status, created_at);
CREATE INDEX reservations_event_idx ON reservations (event_id);
-- Spec section 11: only Super Admin can allocate an auditorium.
CREATE FUNCTION check_auditorium_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('held','confirmed')
     AND EXISTS (SELECT 1 FROM spaces WHERE id = NEW.space_id AND kind = 'auditorium')
     AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.decided_by AND role_key = 'super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can allocate an auditorium' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER auditorium_allocation BEFORE INSERT OR UPDATE ON reservations
  FOR EACH ROW EXECUTE FUNCTION check_auditorium_allocation();
CREATE TABLE reservation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL REFERENCES reservations ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users,
  body text NOT NULL CHECK (btrim(body) <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservation_messages_idx ON reservation_messages (reservation_id, created_at);

CREATE TABLE resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  category text NOT NULL,
  total_quantity integer NOT NULL CHECK (total_quantity >= 0),
  unusable_quantity integer NOT NULL DEFAULT 0,
  low_stock_threshold integer NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (unusable_quantity BETWEEN 0 AND total_quantity)
);
CREATE TABLE resource_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES resources,
  requested_by uuid NOT NULL REFERENCES users,
  department_id uuid REFERENCES departments,
  club_id uuid REFERENCES clubs,
  event_id uuid REFERENCES events,
  quantity integer NOT NULL CHECK (quantity > 0),
  during tstzrange NOT NULL CHECK (NOT isempty(during)),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','cancelled')),
  decided_by uuid REFERENCES users,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(department_id, club_id) = 1),
  CHECK (status NOT IN ('approved','rejected') OR decided_by IS NOT NULL)
);
CREATE INDEX resource_requests_status_idx ON resource_requests (status, created_at);
CREATE TABLE resource_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES resources,
  request_id uuid REFERENCES resource_requests,
  event_id uuid REFERENCES events,
  reservation_id uuid REFERENCES reservations,
  department_id uuid REFERENCES departments,
  quantity integer NOT NULL CHECK (quantity > 0),
  during tstzrange NOT NULL,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','issued','returned','cancelled')),
  allocated_by uuid NOT NULL REFERENCES users,
  returned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT isempty(during) AND lower(during) IS NOT NULL AND upper(during) IS NOT NULL
         AND lower_inc(during) AND NOT upper_inc(during)),
  CHECK (num_nonnulls(event_id, reservation_id, department_id) >= 1),
  CHECK ((status = 'returned') = (returned_at IS NOT NULL))
);
CREATE INDEX resource_allocations_active_idx ON resource_allocations USING gist (resource_id, during)
  WHERE status IN ('reserved','issued');
-- Issued items that are overdue still count as out, because they are not on the shelf.
CREATE FUNCTION allocation_period(during tstzrange, status text) RETURNS tstzrange LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN status = 'issued' THEN tstzrange(lower(during), greatest(upper(during), now()), '[)') ELSE during END
$$;
CREATE FUNCTION check_resource_inventory() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE usable integer; peak integer; span tstzrange;
BEGIN
  IF NEW.status NOT IN ('reserved','issued') THEN RETURN NEW; END IF;
  SELECT total_quantity - unusable_quantity INTO usable FROM resources WHERE id = NEW.resource_id FOR UPDATE;
  span := allocation_period(NEW.during, NEW.status);
  WITH other AS (
    SELECT quantity, allocation_period(during, status) AS p FROM resource_allocations
    WHERE resource_id = NEW.resource_id AND id <> NEW.id AND status IN ('reserved','issued')
  ), points AS (
    SELECT lower(span) AS t UNION SELECT lower(p) FROM other WHERE lower(p) <@ span
  )
  SELECT coalesce(max((SELECT coalesce(sum(quantity), 0) FROM other WHERE p @> t)), 0) INTO peak FROM points;
  IF peak + NEW.quantity > usable THEN
    RAISE EXCEPTION 'Only % available for this period', greatest(usable - peak, 0)
      USING ERRCODE = 'check_violation', CONSTRAINT = 'resource_inventory';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER resource_inventory BEFORE INSERT OR UPDATE ON resource_allocations
  FOR EACH ROW EXECUTE FUNCTION check_resource_inventory();
CREATE TABLE resource_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES resources,
  allocation_id uuid REFERENCES resource_allocations,
  kind text NOT NULL CHECK (kind IN ('damaged','missing')),
  quantity integer NOT NULL CHECK (quantity > 0),
  notes text,
  reported_by uuid NOT NULL REFERENCES users,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE accommodation_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES buildings,
  room_label text NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  instructions text,
  is_demo boolean NOT NULL DEFAULT false,
  UNIQUE (building_id, room_label)
);
CREATE TABLE accommodation_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL REFERENCES accommodation_units,
  guest_id uuid NOT NULL REFERENCES users,
  during tstzrange NOT NULL CHECK (NOT isempty(during)),
  allocated_by uuid NOT NULL REFERENCES users,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  EXCLUDE USING gist (guest_id WITH =, during WITH &&) WHERE (cancelled_at IS NULL)
);
CREATE INDEX accommodation_allocations_unit_idx ON accommodation_allocations (unit_id);
