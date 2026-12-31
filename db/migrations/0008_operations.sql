-- What the operational dashboards need beyond the foundation schema.
ALTER TABLE events ADD COLUMN space_id uuid REFERENCES spaces;
ALTER TABLE events ADD COLUMN review_note text;

-- Which kinds of people a gate admits
CREATE TABLE gate_categories (
  gate_id uuid NOT NULL REFERENCES gates ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('student','silver','gold','performer','artist','vip','visitor')),
  PRIMARY KEY (gate_id, category)
);

-- Clubs can hold equipment too
ALTER TABLE resource_allocations ADD COLUMN club_id uuid REFERENCES clubs;
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'resource_allocations'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%num_nonnulls%';
  EXECUTE format('ALTER TABLE resource_allocations DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE resource_allocations ADD CONSTRAINT allocation_has_holder
  CHECK (num_nonnulls(event_id, reservation_id, department_id, club_id) >= 1);

CREATE TABLE helpdesk_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES helpdesk_tickets ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users,
  change text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX helpdesk_history_idx ON helpdesk_history (ticket_id, id);
CREATE TRIGGER append_only BEFORE UPDATE ON helpdesk_history FOR EACH ROW EXECUTE FUNCTION reject_change();
REVOKE UPDATE, DELETE ON helpdesk_history FROM atmos_app;

ALTER TABLE bulletins ADD COLUMN audience text NOT NULL DEFAULT 'public' CHECK (audience IN ('public','department'));
ALTER TABLE bulletins ADD COLUMN emergency_kind text
  CHECK (emergency_kind IN ('general','gate_closure','venue_change','crowd_diversion','medical'));
ALTER TABLE bulletins ADD COLUMN gate_id uuid REFERENCES gates;
ALTER TABLE bulletins ADD COLUMN space_id uuid REFERENCES spaces;
ALTER TABLE bulletins ADD CONSTRAINT department_audience CHECK (audience = 'public' OR department_id IS NOT NULL);

ALTER TABLE personal_schedule_items ADD COLUMN reminded_at timestamptz;

-- A room never holds more guests at once than its capacity
CREATE FUNCTION check_accommodation_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cap integer; peak integer;
BEGIN
  IF NEW.cancelled_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT capacity INTO cap FROM accommodation_units WHERE id = NEW.unit_id FOR UPDATE;
  WITH other AS (
    SELECT during FROM accommodation_allocations WHERE unit_id = NEW.unit_id AND id <> NEW.id AND cancelled_at IS NULL
  ), points AS (
    SELECT lower(NEW.during) AS t UNION SELECT lower(during) FROM other WHERE lower(during) <@ NEW.during
  )
  SELECT coalesce(max((SELECT count(*) FROM other WHERE during @> t)), 0) INTO peak FROM points;
  IF peak + 1 > cap THEN
    RAISE EXCEPTION 'That room is full for those dates' USING ERRCODE = 'check_violation', CONSTRAINT = 'unit_capacity';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER unit_capacity BEFORE INSERT OR UPDATE ON accommodation_allocations
  FOR EACH ROW EXECUTE FUNCTION check_accommodation_capacity();
