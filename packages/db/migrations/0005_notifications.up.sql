-- Notification preferences (per user) and the e-mail outbox drained by the worker (R-VW-6).

CREATE TABLE notification_preferences (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event       text NOT NULL,
  channel     text NOT NULL DEFAULT 'email',
  enabled     boolean NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event, channel),
  CONSTRAINT notification_pref_event_chk CHECK (event IN ('dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected')),
  CONSTRAINT notification_pref_channel_chk CHECK (channel IN ('email'))
);

CREATE TABLE notification_outbox (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  country_id       uuid NOT NULL REFERENCES countries (id),
  project_id       uuid REFERENCES projects (id) ON DELETE SET NULL,
  user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel          text NOT NULL DEFAULT 'email',
  event            text NOT NULL,
  dataset_id       uuid REFERENCES datasets (id) ON DELETE SET NULL,
  payload          jsonb NOT NULL,                  -- no comment text, no respondent data
  status           text NOT NULL DEFAULT 'pending',
  attempts         integer NOT NULL DEFAULT 0,
  last_error       text,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  CONSTRAINT notification_outbox_status_chk CHECK (status IN ('pending', 'sent', 'failed')),
  CONSTRAINT notification_outbox_event_chk CHECK (event IN ('dataset_awaiting_review', 'comment_added', 'dataset_validated', 'dataset_rejected')),
  CONSTRAINT notification_outbox_channel_chk CHECK (channel IN ('email'))
);
CREATE INDEX notification_outbox_pending_idx ON notification_outbox (next_attempt_at) WHERE status = 'pending';
