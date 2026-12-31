-- Temporary passwords, and permissions that follow a delegated operational area (D7).
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

-- What delegating an area gives. Seeded from the shared contracts.
CREATE TABLE area_permissions (
  area_key text NOT NULL REFERENCES operational_areas (key) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permissions ON DELETE CASCADE,
  PRIMARY KEY (area_key, permission_key)
);
REVOKE INSERT, UPDATE, DELETE ON area_permissions FROM atmos_app;

-- The auditorium is exclusively Super Admin's (spec section 11).
ALTER TABLE operational_areas ADD CONSTRAINT auditorium_not_delegable
  CHECK (key <> 'auditorium' OR (delegated_department_id IS NULL AND delegated_user_id IS NULL));

-- Empty: part of the department's own limit. Set: added because an area was delegated to it.
ALTER TABLE department_permissions ADD COLUMN via_area_id uuid REFERENCES operational_areas ON DELETE CASCADE;

CREATE FUNCTION sync_delegated_permissions(dept uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF dept IS NULL THEN RETURN; END IF;
  -- Removing a row also removes it from members who held it.
  DELETE FROM department_permissions d WHERE d.department_id = dept AND d.via_area_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM operational_areas a JOIN area_permissions p ON p.area_key = a.key
    WHERE a.delegated_department_id = dept AND p.permission_key = d.permission_key);
  INSERT INTO department_permissions (department_id, permission_key, via_area_id)
    SELECT dept, p.permission_key, a.id FROM operational_areas a JOIN area_permissions p ON p.area_key = a.key
    WHERE a.delegated_department_id = dept
    ON CONFLICT DO NOTHING;
END $$;
REVOKE EXECUTE ON FUNCTION sync_delegated_permissions(uuid) FROM PUBLIC;

CREATE FUNCTION area_delegation_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'operational_areas' THEN
    IF TG_OP = 'UPDATE' THEN PERFORM sync_delegated_permissions(OLD.delegated_department_id); END IF;
    PERFORM sync_delegated_permissions(NEW.delegated_department_id);
  ELSE
    PERFORM sync_delegated_permissions(a.delegated_department_id) FROM operational_areas a
      WHERE a.key = coalesce(to_jsonb(NEW) ->> 'area_key', to_jsonb(OLD) ->> 'area_key');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER sync_delegation AFTER INSERT OR UPDATE OF delegated_department_id ON operational_areas
  FOR EACH ROW EXECUTE FUNCTION area_delegation_changed();
CREATE TRIGGER sync_delegation AFTER INSERT OR DELETE ON area_permissions
  FOR EACH ROW EXECUTE FUNCTION area_delegation_changed();
