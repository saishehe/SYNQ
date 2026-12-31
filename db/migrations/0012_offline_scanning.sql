-- Offline gate lists, scan synchronisation and conflict review.

ALTER TABLE scan_records DROP CONSTRAINT scan_reason;
ALTER TABLE scan_records ADD CONSTRAINT scan_reason CHECK (reason IN ('malformed','unknown_key','bad_signature','token_expired','pass_expired','wrong_day',
  'wrong_event','not_on_list','revoked','superseded','wrong_gate','gate_closed','outside_hours','entry_limit','too_soon','no_list','manual_entry'));
-- Someone let in without a connection must have been on a list the server signed.
ALTER TABLE scan_records ADD CONSTRAINT offline_entry_has_list CHECK (NOT (accepted AND captured_offline) OR manifest_id IS NOT NULL);

-- duplicate: more entries than the pass allows, or too close together.
-- withdrawn: let in offline after the pass was withdrawn. overruled: let in by the phone although the server had refused.
ALTER TABLE scan_conflicts ADD COLUMN kind text NOT NULL DEFAULT 'duplicate' CHECK (kind IN ('duplicate','withdrawn','overruled')),
  ALTER COLUMN first_scan_id DROP NOT NULL,
  ADD CONSTRAINT duplicate_names_both CHECK ((kind = 'duplicate') = (first_scan_id IS NOT NULL)),
  ADD CONSTRAINT resolution_explained CHECK (status = 'open' OR resolution IS NOT NULL);
CREATE UNIQUE INDEX one_flag_per_scan ON scan_conflicts (second_scan_id, kind) WHERE kind <> 'duplicate';
CREATE INDEX scan_conflicts_open_idx ON scan_conflicts (created_at) WHERE status = 'open';

REVOKE UPDATE, DELETE ON gate_manifests, scan_conflicts FROM atmos_app;
GRANT UPDATE (status, resolved_by, resolution, resolved_at) ON scan_conflicts TO atmos_app;
