-- Identity, permissions, organisations, shared infrastructure.
-- Money is bigint paise. Times are timestamptz. Status values are CHECK constraints.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TABLE permissions (
  key text PRIMARY KEY CHECK (key ~ '^[a-z_]+\.[a-z_]+$'),
  description text NOT NULL
);
CREATE TABLE roles (
  key text PRIMARY KEY,
  name text NOT NULL
);
CREATE TABLE role_permissions (
  role_key text NOT NULL REFERENCES roles ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permissions ON DELETE CASCADE,
  PRIMARY KEY (role_key, permission_key)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_key text NOT NULL REFERENCES roles,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND position('@' in email) > 1),
  password_hash text NOT NULL,
  full_name text NOT NULL CHECK (btrim(full_name) <> ''),
  initials text NOT NULL CHECK (length(initials) BETWEEN 1 AND 4),
  phone text,
  student_id text UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email),
  CHECK (student_id IS NULL OR role_key = 'student')
);
CREATE INDEX users_role_idx ON users (role_key);

-- Fixed for life, because other tables rely on it. Department and club access use memberships.
CREATE FUNCTION keep_user_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role_key <> OLD.role_key THEN
    RAISE EXCEPTION 'An account role cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fixed_role BEFORE UPDATE OF role_key ON users FOR EACH ROW EXECUTE FUNCTION keep_user_role();

-- Usage: CREATE TRIGGER ... EXECUTE FUNCTION require_user_role('<column>', '<role>')
CREATE FUNCTION require_user_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
BEGIN
  IF uid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users WHERE id = uid AND role_key = TG_ARGV[1]) THEN
    RAISE EXCEPTION '%.% must reference a user with role %', TG_TABLE_NAME, TG_ARGV[0], TG_ARGV[1]
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  family_id uuid NOT NULL,
  refresh_token_hash bytea NOT NULL UNIQUE,
  replaced_by uuid REFERENCES sessions ON DELETE SET NULL,
  user_agent text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_family_idx ON sessions (family_id);

-- department_permissions is a ceiling: a member can never be granted anything outside it.
CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE department_permissions (
  department_id uuid NOT NULL REFERENCES departments ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permissions ON DELETE CASCADE,
  PRIMARY KEY (department_id, permission_key)
);
CREATE TABLE department_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL REFERENCES departments,
  user_id uuid NOT NULL REFERENCES users,
  title text,
  granted_by uuid NOT NULL REFERENCES users,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES users,
  revoked_at timestamptz,
  UNIQUE (id, department_id),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX department_memberships_active ON department_memberships (department_id, user_id) WHERE revoked_at IS NULL;
CREATE INDEX department_memberships_user_idx ON department_memberships (user_id);
CREATE TRIGGER member_is_student BEFORE INSERT OR UPDATE OF user_id ON department_memberships
  FOR EACH ROW EXECUTE FUNCTION require_user_role('user_id', 'student');
CREATE TRIGGER granted_by_admin BEFORE INSERT OR UPDATE OF granted_by ON department_memberships
  FOR EACH ROW EXECUTE FUNCTION require_user_role('granted_by', 'super_admin');
CREATE TABLE membership_permissions (
  membership_id uuid NOT NULL,
  department_id uuid NOT NULL,
  permission_key text NOT NULL,
  PRIMARY KEY (membership_id, permission_key),
  FOREIGN KEY (membership_id, department_id) REFERENCES department_memberships (id, department_id) ON DELETE CASCADE,
  FOREIGN KEY (department_id, permission_key) REFERENCES department_permissions ON DELETE CASCADE
);

CREATE TABLE clubs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text,
  active boolean NOT NULL DEFAULT true,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE club_grantable_permissions (
  permission_key text PRIMARY KEY REFERENCES permissions ON DELETE CASCADE
);
CREATE TABLE club_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES clubs,
  user_id uuid NOT NULL REFERENCES users,
  title text,
  granted_by uuid NOT NULL REFERENCES users,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES users,
  revoked_at timestamptz,
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX club_memberships_active ON club_memberships (club_id, user_id) WHERE revoked_at IS NULL;
CREATE INDEX club_memberships_user_idx ON club_memberships (user_id);
CREATE TRIGGER member_is_student BEFORE INSERT OR UPDATE OF user_id ON club_memberships
  FOR EACH ROW EXECUTE FUNCTION require_user_role('user_id', 'student');
CREATE TRIGGER granted_by_admin BEFORE INSERT OR UPDATE OF granted_by ON club_memberships
  FOR EACH ROW EXECUTE FUNCTION require_user_role('granted_by', 'super_admin');
CREATE TABLE club_membership_permissions (
  membership_id uuid NOT NULL REFERENCES club_memberships ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES club_grantable_permissions ON DELETE CASCADE,
  PRIMARY KEY (membership_id, permission_key)
);

-- Every area always has an owner: a delegate if set, otherwise accountable_role (Super Admin).
CREATE TABLE operational_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  accountable_role text NOT NULL DEFAULT 'super_admin' REFERENCES roles,
  delegated_department_id uuid REFERENCES departments ON DELETE SET NULL,
  delegated_user_id uuid REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operational_area_escalations (
  area_id uuid NOT NULL REFERENCES operational_areas ON DELETE CASCADE,
  level smallint NOT NULL CHECK (level > 0),
  department_id uuid REFERENCES departments ON DELETE CASCADE,
  role_key text REFERENCES roles,
  after_minutes integer NOT NULL CHECK (after_minutes >= 0),
  PRIMARY KEY (area_id, level),
  CHECK (num_nonnulls(department_id, role_key) = 1)
);

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uploaded_by uuid NOT NULL REFERENCES users,
  storage_key text NOT NULL UNIQUE,
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  actor_id uuid NOT NULL REFERENCES users,
  operation text NOT NULL,
  key uuid NOT NULL,
  request_hash bytea NOT NULL,
  response_status smallint,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, operation, key)
);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES users,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}',
  request_id text,
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, id DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, id DESC);

-- Written in the same transaction as the change it describes, then broadcast.
CREATE TABLE outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room text NOT NULL,
  event text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX outbox_pending_idx ON outbox (id) WHERE published_at IS NULL;
CREATE FUNCTION notify_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_notify('atmos_outbox', ''); RETURN NULL; END $$;
CREATE TRIGGER outbox_notify AFTER INSERT ON outbox FOR EACH STATEMENT EXECUTE FUNCTION notify_outbox();
