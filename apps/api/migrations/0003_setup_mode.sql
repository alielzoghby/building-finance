-- Setup mode (BRD v1.1 §3.4, approved 2026-11-03)
-- While a building is IN_SETUP, persons, apartments and assignments can be freely edited and
-- permanently deleted (including their audit rows). After the ADMIN completes the setup, the normal
-- rules apply again (no deletes, history preserved). Setup can be reopened only while no month exists.

ALTER TABLE buildings
  ADD COLUMN setup_status TEXT NOT NULL DEFAULT 'IN_SETUP' CHECK (setup_status IN ('IN_SETUP', 'COMPLETED')),
  ADD COLUMN setup_completed_at TIMESTAMPTZ,
  ADD COLUMN setup_completed_by UUID REFERENCES app_users(id);

-- Existing buildings stay IN_SETUP: completing setup is always an explicit ADMIN decision.

CREATE OR REPLACE FUNCTION building_in_setup(p_building_id UUID) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM buildings WHERE id = p_building_id AND setup_status = 'IN_SETUP');
$$;

-- Assignments: free edits and deletes during setup; afterwards only valid_to may change.
CREATE OR REPLACE FUNCTION apartment_assignments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  in_setup boolean;
BEGIN
  SELECT building_in_setup(a.building_id) INTO in_setup FROM apartments a WHERE a.id = OLD.apartment_id;
  IF in_setup THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'apartment assignments cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.apartment_id <> OLD.apartment_id
     OR NEW.person_id <> OLD.person_id
     OR NEW.valid_from <> OLD.valid_from THEN
    RAISE EXCEPTION 'only valid_to of an assignment can be changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

-- Audit rows of setup data (persons, apartments, assignments) can be deleted only during setup.
CREATE OR REPLACE FUNCTION audit_logs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND OLD.entity_type IN ('person', 'apartment', 'apartment_assignment')
     AND building_in_setup(OLD.building_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'table audit_logs is append-only (% is not allowed)', TG_OP USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER audit_logs_append_only ON audit_logs;
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_guard();

-- Persons and apartments can be deleted only during setup.
CREATE OR REPLACE FUNCTION setup_only_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT building_in_setup(OLD.building_id) THEN
    RAISE EXCEPTION '% cannot be deleted after setup is completed', TG_TABLE_NAME USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER persons_delete_guard BEFORE DELETE ON persons
  FOR EACH ROW EXECUTE FUNCTION setup_only_delete_guard();
CREATE TRIGGER apartments_delete_guard BEFORE DELETE ON apartments
  FOR EACH ROW EXECUTE FUNCTION setup_only_delete_guard();
