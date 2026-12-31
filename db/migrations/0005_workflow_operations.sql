-- Workflows, bulletin, notifications, helpdesk, operations.
CREATE TABLE workflow_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL, version integer NOT NULL CHECK (version > 0),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, version)
);
CREATE UNIQUE INDEX one_active_template ON workflow_templates (key) WHERE active;
CREATE TABLE workflow_template_steps (
  template_id uuid NOT NULL REFERENCES workflow_templates ON DELETE CASCADE,
  key text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('approval','action','information')),
  area_id uuid NOT NULL REFERENCES operational_areas,
  condition text CHECK (condition IN ('needs_auditorium','needs_resources','is_pro_show','needs_wallet')),
  completes_with text CHECK (completes_with IN ('reservation','resource_allocation','entry_window','event')),
  blocking boolean NOT NULL DEFAULT true,
  due_minutes integer CHECK (due_minutes > 0),
  PRIMARY KEY (template_id, key)
);
CREATE TABLE workflow_template_dependencies (
  template_id uuid NOT NULL,
  step_key text NOT NULL,
  depends_on_key text NOT NULL,
  PRIMARY KEY (template_id, step_key, depends_on_key),
  FOREIGN KEY (template_id, step_key) REFERENCES workflow_template_steps ON DELETE CASCADE,
  FOREIGN KEY (template_id, depends_on_key) REFERENCES workflow_template_steps ON DELETE CASCADE,
  CHECK (step_key <> depends_on_key)
);
CREATE TABLE workflow_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES workflow_templates,
  event_id uuid REFERENCES events,
  event_revision integer,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','rejected','cancelled')),
  started_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_running_workflow ON workflow_instances (event_id) WHERE status = 'running';
-- Tasks are copied from the template, so later template edits never change running work.
CREATE TABLE workflow_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES workflow_instances ON DELETE CASCADE,
  step_key text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('approval','action','information')),
  area_id uuid NOT NULL REFERENCES operational_areas,
  assignee_id uuid REFERENCES users,
  blocking boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'blocked'
    CHECK (status IN ('blocked','ready','in_progress','completed','rejected','cancelled','skipped')),
  linked_type text CHECK (linked_type IN ('reservation','resource_allocation','entry_window','event')),
  linked_id uuid,
  due_at timestamptz,
  escalation_level smallint NOT NULL DEFAULT 0,
  decided_by uuid REFERENCES users,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, step_key), UNIQUE (id, instance_id),
  CONSTRAINT a_person_decides CHECK (kind = 'information' OR status NOT IN ('completed','rejected')
    OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX workflow_tasks_open_idx ON workflow_tasks (area_id, status, due_at) WHERE status IN ('ready','in_progress');
CREATE TABLE workflow_task_dependencies (
  instance_id uuid NOT NULL,
  task_id uuid NOT NULL,
  depends_on_id uuid NOT NULL,
  PRIMARY KEY (task_id, depends_on_id),
  FOREIGN KEY (task_id, instance_id) REFERENCES workflow_tasks (id, instance_id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on_id, instance_id) REFERENCES workflow_tasks (id, instance_id) ON DELETE CASCADE,
  CHECK (task_id <> depends_on_id)
);

CREATE TABLE bulletins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category text NOT NULL CHECK (category IN ('general','department','emergency','event_change','artist','venue_change','food','instructions')),
  department_id uuid REFERENCES departments,
  title text NOT NULL, body text NOT NULL,
  urgent boolean NOT NULL DEFAULT false,
  published_by uuid NOT NULL REFERENCES users,
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (category <> 'department' OR department_id IS NOT NULL)
);
CREATE INDEX bulletins_recent_idx ON bulletins (published_at DESC) WHERE withdrawn_at IS NULL;
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind text NOT NULL, title text NOT NULL, body text,
  link text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE helpdesk_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_by uuid NOT NULL REFERENCES users,
  category text NOT NULL CHECK (category IN ('lost_found','accommodation','room','wallet','registration','event','security','general')),
  area_id uuid NOT NULL REFERENCES operational_areas,
  club_id uuid REFERENCES clubs,
  event_id uuid REFERENCES events,
  subject text NOT NULL, description text NOT NULL,
  attachment_id uuid REFERENCES attachments ON DELETE SET NULL,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting','resolved','closed')),
  resolution text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'resolved' OR (resolution IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX helpdesk_tickets_creator_idx ON helpdesk_tickets (created_by, created_at DESC);
CREATE INDEX helpdesk_tickets_area_idx ON helpdesk_tickets (area_id, status);
CREATE TABLE ticket_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES helpdesk_tickets ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users,
  body text NOT NULL CHECK (btrim(body) <> ''),
  internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_comments_idx ON ticket_comments (ticket_id, created_at);

CREATE TABLE operational_schedule_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id uuid REFERENCES departments,
  club_id uuid REFERENCES clubs,
  gate_id uuid REFERENCES gates,
  event_id uuid REFERENCES events,
  kind text NOT NULL,
  title text NOT NULL,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  updated_by uuid NOT NULL REFERENCES users,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (num_nonnulls(department_id, club_id) = 1)
);
CREATE INDEX operational_schedule_idx ON operational_schedule_items (department_id, starts_at);
CREATE TABLE crowd_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid REFERENCES spaces,
  gate_id uuid REFERENCES gates,
  level text NOT NULL CHECK (level IN ('low','moderate','high')),
  source text NOT NULL CHECK (source IN ('reported','estimated')),
  reported_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(space_id, gate_id) = 1),
  CHECK (source <> 'reported' OR reported_by IS NOT NULL)
);
CREATE INDEX crowd_reports_recent_idx ON crowd_reports (created_at DESC);
CREATE TABLE alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('gate_congestion','room_conflict','resource_shortage','low_stock','failed_transactions',
    'scan_conflict','overdue_task','ledger_mismatch','emergency')),
  severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  area_id uuid REFERENCES operational_areas,
  dedupe_key text NOT NULL,
  message text NOT NULL,
  entity_type text, entity_id text,
  acknowledged_by uuid REFERENCES users, acknowledged_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_open_alert ON alerts (dedupe_key) WHERE resolved_at IS NULL;
