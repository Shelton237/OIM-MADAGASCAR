-- Thresholds, alerts, alert history and the notification outbox (BE-24; R-AL-1..8).

CREATE TABLE thresholds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id          uuid NOT NULL REFERENCES countries (id),
  project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  indicator_id        uuid NOT NULL REFERENCES indicators (id) ON DELETE CASCADE,
  name                text NOT NULL,
  rule                jsonb NOT NULL,                 -- { type: absolute | relative, ... }
  target_level        text NOT NULL,
  target_ids          uuid[],                         -- NULL: every unit / site of the level
  overrides           jsonb NOT NULL DEFAULT '[]'::jsonb,
  severity            text NOT NULL DEFAULT 'warning',
  min_repeat_minutes  integer NOT NULL DEFAULT 1440,  -- R-AL-8
  recipients          jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{ channel, address }]
  states              text[] NOT NULL DEFAULT '{ingested,provisional,under_review,validated,published}',
  enabled             boolean NOT NULL DEFAULT true,
  created_by          uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thresholds_level_chk CHECK (target_level IN ('country', 'region', 'district', 'commune', 'site')),
  CONSTRAINT thresholds_severity_chk CHECK (severity IN ('warning', 'critical')),
  CONSTRAINT thresholds_repeat_chk CHECK (min_repeat_minutes >= 0)
);
CREATE INDEX thresholds_project_idx ON thresholds (project_id, enabled);
CREATE INDEX thresholds_indicator_idx ON thresholds (indicator_id);

CREATE TABLE alerts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id         uuid NOT NULL REFERENCES countries (id),
  project_id         uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  threshold_id       uuid NOT NULL REFERENCES thresholds (id) ON DELETE CASCADE,
  indicator_id       uuid NOT NULL REFERENCES indicators (id) ON DELETE CASCADE,
  severity           text NOT NULL,
  status             text NOT NULL DEFAULT 'open',
  unit_level         text NOT NULL,
  unit_id            uuid,
  site_id            uuid,
  target_name        text,
  rule_type          text NOT NULL,
  value              numeric,
  baseline           numeric,
  change_pct         numeric,
  window_start       date NOT NULL,
  window_end         date NOT NULL,
  raised_at          timestamptz NOT NULL DEFAULT now(),
  last_evaluated_at  timestamptz NOT NULL DEFAULT now(),
  last_notified_at   timestamptz,
  acknowledged_at    timestamptz,
  acknowledged_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  acknowledge_note   text,
  resolved_at        timestamptz,
  CONSTRAINT alerts_status_chk CHECK (status IN ('open', 'acknowledged', 'resolved')),
  CONSTRAINT alerts_severity_chk CHECK (severity IN ('warning', 'critical')),
  CONSTRAINT alerts_level_chk CHECK (unit_level IN ('country', 'region', 'district', 'commune', 'site'))
);
-- At most one live alert per condition (threshold x target); resolved alerts are the history.
CREATE UNIQUE INDEX alerts_active_uq ON alerts
  (threshold_id, unit_level, COALESCE(unit_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status IN ('open', 'acknowledged');
CREATE INDEX alerts_project_status_idx ON alerts (project_id, status, raised_at DESC);
CREATE INDEX alerts_unit_idx ON alerts (project_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX alerts_site_idx ON alerts (project_id, site_id) WHERE site_id IS NOT NULL;
CREATE INDEX alerts_threshold_idx ON alerts (threshold_id, raised_at DESC);

-- Append-only alert history (R-AL-5). Actor is NULL for system events. Rows disappear only through the
-- cascade of a deleted threshold; UPDATE is rejected.
CREATE TABLE alert_events (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alert_id  uuid NOT NULL REFERENCES alerts (id) ON DELETE CASCADE,
  type      text NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  actor_id  uuid REFERENCES users (id) ON DELETE SET NULL,
  data      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX alert_events_alert_idx ON alert_events (alert_id, at, id);

CREATE FUNCTION alert_events_reject_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'alert_events is append-only (% rejected)', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER alert_events_no_update BEFORE UPDATE ON alert_events FOR EACH ROW EXECUTE FUNCTION alert_events_reject_update();

-- Outbox: one row per (alert, recipient). The channel is a plain text key resolved by the worker's channel
-- registry, so adding WhatsApp needs no schema change (R-AL-7).
CREATE TABLE alert_notifications (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alert_id         uuid NOT NULL REFERENCES alerts (id) ON DELETE CASCADE,
  project_id       uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  channel          text NOT NULL,
  address          text NOT NULL,
  kind             text NOT NULL DEFAULT 'raised',   -- raised | repeated
  payload          jsonb NOT NULL,                   -- aggregates only, never respondent data
  status           text NOT NULL DEFAULT 'pending',
  attempts         integer NOT NULL DEFAULT 0,
  last_error       text,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  CONSTRAINT alert_notifications_status_chk CHECK (status IN ('pending', 'sent', 'failed'))
);
CREATE INDEX alert_notifications_pending_idx ON alert_notifications (next_attempt_at) WHERE status = 'pending';
CREATE INDEX alert_notifications_alert_idx ON alert_notifications (alert_id);
