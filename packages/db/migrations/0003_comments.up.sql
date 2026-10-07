-- Threaded, attributable, resolvable comments at dataset, record and field level (R-VW-2).
-- Comments are immutable: only the resolution columns may change, and rows are never deleted.

CREATE TABLE comments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id     uuid NOT NULL REFERENCES countries (id),
  project_id     uuid NOT NULL REFERENCES projects (id),
  dataset_id     uuid NOT NULL REFERENCES datasets (id) ON DELETE RESTRICT,
  -- NULL for the root of a thread; replies point to the root (one level of nesting).
  parent_id      uuid REFERENCES comments (id) ON DELETE RESTRICT,
  level          text NOT NULL,
  submission_id  uuid,                              -- no FK: see dataset_submissions
  field_name     text,
  author_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  body           text NOT NULL,
  mentions       uuid[] NOT NULL DEFAULT '{}',
  resolved_at    timestamptz,
  resolved_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT comments_level_chk CHECK (level IN ('dataset', 'record', 'field')),
  CONSTRAINT comments_target_chk CHECK (
    (level = 'dataset' AND submission_id IS NULL AND field_name IS NULL)
    OR (level = 'record' AND submission_id IS NOT NULL AND field_name IS NULL)
    OR (level = 'field' AND submission_id IS NOT NULL AND field_name IS NOT NULL)
  ),
  CONSTRAINT comments_body_chk CHECK (length(btrim(body)) > 0 AND length(body) <= 5000),
  CONSTRAINT comments_resolve_root_chk CHECK (parent_id IS NULL OR (resolved_at IS NULL AND resolved_by IS NULL))
);
CREATE INDEX comments_dataset_idx ON comments (dataset_id, created_at);
CREATE INDEX comments_parent_idx ON comments (parent_id);
CREATE INDEX comments_record_idx ON comments (dataset_id, submission_id) WHERE submission_id IS NOT NULL;

CREATE FUNCTION comments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'comments cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.dataset_id IS DISTINCT FROM OLD.dataset_id
     OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
     OR NEW.level IS DISTINCT FROM OLD.level
     OR NEW.submission_id IS DISTINCT FROM OLD.submission_id
     OR NEW.field_name IS DISTINCT FROM OLD.field_name
     OR NEW.author_id IS DISTINCT FROM OLD.author_id
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.mentions IS DISTINCT FROM OLD.mentions
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'comments are immutable (only resolution may change)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER comments_immutable
  BEFORE UPDATE OR DELETE ON comments
  FOR EACH ROW EXECUTE FUNCTION comments_guard();
