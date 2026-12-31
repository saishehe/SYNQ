-- The workflow engine: any kind of record can be driven by any definition.
ALTER TABLE workflow_templates ADD COLUMN subject text NOT NULL DEFAULT 'manual'
  CHECK (subject IN ('event','reservation','resource_request','ticket','manual'));

DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname, conrelid::regclass AS tbl FROM pg_constraint WHERE contype = 'c'
    AND conrelid IN ('workflow_template_steps'::regclass, 'workflow_tasks'::regclass)
    AND (pg_get_constraintdef(oid) LIKE '%needs_auditorium%' OR pg_get_constraintdef(oid) LIKE '%entry_window%') LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;

ALTER TABLE workflow_template_steps
  ALTER COLUMN area_id DROP NOT NULL,
  ADD COLUMN position smallint NOT NULL DEFAULT 0,
  ADD COLUMN owner text NOT NULL DEFAULT 'area' CHECK (owner IN ('area','subject','requester')),
  ADD COLUMN priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  ADD COLUMN due_from text NOT NULL DEFAULT 'ready' CHECK (due_from IN ('ready','start','end')),
  ADD COLUMN on_reject text,
  -- Holds the workflow to a real record or a required approval: Admin may retime it, not remove it.
  ADD COLUMN locked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT step_condition CHECK (condition IN
    ('needs_auditorium','needs_room','needs_resources','needs_wallet','is_pro_show','near_proshow')),
  ADD CONSTRAINT step_binding CHECK (completes_with IN
    ('event_review','event_publication','proshow_plan','proshow_approval','proshow_quota','proshow_publication',
     'reservation','reservation_closed','resource_requests','resource_request','allocation_issued','allocation_returned',
     'entry_window','ticket_assigned','ticket_resolved')),
  ADD CONSTRAINT step_has_owner CHECK ((owner = 'area') = (area_id IS NOT NULL)),
  ADD CONSTRAINT step_on_reject FOREIGN KEY (template_id, on_reject) REFERENCES workflow_template_steps (template_id, key) DEFERRABLE INITIALLY DEFERRED;

DROP INDEX one_running_workflow;
ALTER TABLE workflow_instances
  ADD COLUMN subject_type text NOT NULL DEFAULT 'manual'
    CHECK (subject_type IN ('event','reservation','resource_request','ticket','manual')),
  ADD COLUMN subject_id uuid,
  ADD COLUMN round integer NOT NULL DEFAULT 1 CHECK (round > 0),
  ADD COLUMN finished_at timestamptz;
UPDATE workflow_instances SET subject_type = 'event', subject_id = event_id WHERE event_id IS NOT NULL;
ALTER TABLE workflow_instances DROP COLUMN event_id, DROP COLUMN event_revision,
  ADD CHECK ((subject_type = 'manual') = (subject_id IS NULL));
CREATE UNIQUE INDEX one_running_workflow ON workflow_instances (subject_type, subject_id) WHERE status = 'running';
CREATE INDEX workflow_instances_subject_idx ON workflow_instances (subject_type, subject_id, created_at DESC);

ALTER TABLE workflow_tasks DROP COLUMN linked_type, DROP COLUMN linked_id;
ALTER TABLE workflow_tasks
  ALTER COLUMN area_id DROP NOT NULL,
  ADD COLUMN position smallint NOT NULL DEFAULT 0,
  ADD COLUMN owner text NOT NULL DEFAULT 'area' CHECK (owner IN ('area','subject','requester')),
  ADD COLUMN club_id uuid REFERENCES clubs,
  ADD COLUMN priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  ADD COLUMN condition text,
  ADD COLUMN completes_with text,
  ADD COLUMN due_minutes integer,
  ADD COLUMN due_from text NOT NULL DEFAULT 'ready',
  ADD COLUMN on_reject text,
  ADD COLUMN ready_at timestamptz,
  ADD CONSTRAINT task_has_owner CHECK (area_id IS NOT NULL OR owner = 'requester'),
  ADD CONSTRAINT only_approvals_are_rejected CHECK (status <> 'rejected' OR kind = 'approval');
CREATE INDEX workflow_tasks_assignee_idx ON workflow_tasks (assignee_id) WHERE status IN ('ready','in_progress');
CREATE INDEX workflow_tasks_due_idx ON workflow_tasks (due_at) WHERE status IN ('ready','in_progress');

-- The database refuses a task that skips its queue, whatever the application does.
CREATE FUNCTION check_task_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed boolean;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  allowed := CASE OLD.status
    WHEN 'blocked' THEN NEW.status IN ('ready','skipped','cancelled')
    WHEN 'ready' THEN NEW.status IN ('in_progress','completed','rejected','blocked','skipped','cancelled')
    WHEN 'in_progress' THEN NEW.status IN ('ready','completed','rejected','blocked','skipped','cancelled')
    WHEN 'cancelled' THEN false
    ELSE NEW.status = 'blocked' -- completed, rejected and skipped can only be reopened
  END;
  IF NOT allowed THEN
    RAISE EXCEPTION 'A % task cannot become %', OLD.status, NEW.status USING ERRCODE = 'check_violation', CONSTRAINT = 'task_transition';
  END IF;
  IF NEW.status IN ('ready','in_progress','completed','rejected') AND EXISTS (
    SELECT 1 FROM workflow_task_dependencies d JOIN workflow_tasks t ON t.id = d.depends_on_id
    WHERE d.task_id = NEW.id AND t.blocking AND t.status NOT IN ('completed','skipped')) THEN
    RAISE EXCEPTION 'Earlier steps are not finished' USING ERRCODE = 'check_violation', CONSTRAINT = 'task_dependencies';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_transition BEFORE UPDATE OF status ON workflow_tasks FOR EACH ROW EXECUTE FUNCTION check_task_transition();

CREATE TABLE workflow_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES workflow_instances,
  task_id uuid REFERENCES workflow_tasks,
  actor_id uuid REFERENCES users,            -- empty: the engine itself
  action text NOT NULL,
  from_status text, to_status text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_history_idx ON workflow_history (instance_id, id);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON workflow_history FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON workflow_history EXECUTE FUNCTION reject_change();
REVOKE UPDATE, DELETE ON workflow_history FROM atmos_app;

ALTER TABLE helpdesk_tickets ADD COLUMN assignee_id uuid REFERENCES users;
ALTER TABLE reservations ADD COLUMN closed_at timestamptz, ADD COLUMN closed_by uuid REFERENCES users,
  ADD CHECK ((closed_at IS NULL) = (closed_by IS NULL));

-- Approving a pro-show is Super Admin's check on DoPE, so it cannot be handed over either.
ALTER TABLE operational_areas DROP CONSTRAINT auditorium_not_delegable;
ALTER TABLE operational_areas ADD CONSTRAINT auditorium_not_delegable
  CHECK (key NOT IN ('auditorium','proshow_approval') OR (delegated_department_id IS NULL AND delegated_user_id IS NULL));
