-- The campus map. Every numbered place in packages/contracts/data/campus.json has a row in buildings.
ALTER TABLE buildings ADD COLUMN map_key text UNIQUE CHECK (map_key ~ '^[A-Z][0-9]{2}$');
ALTER TABLE gates ADD COLUMN building_id uuid REFERENCES buildings;
ALTER TABLE vendors ADD COLUMN building_id uuid REFERENCES buildings;

-- Walking routes DOSH keeps for certain passes, usually during a pro-show.
CREATE TABLE route_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  paths text[] NOT NULL CHECK (cardinality(paths) > 0),
  categories text[] NOT NULL CHECK (cardinality(categories) > 0
    AND categories <@ ARRAY['student','silver','gold','performer','artist','vip','visitor']),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES users,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX route_rules_current_idx ON route_rules (ends_at) WHERE ended_at IS NULL;
