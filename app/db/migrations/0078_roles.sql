-- Administrators of this deployment. `admin_since` is set while a person is
-- one; `admin_added_by` names who added them, and is null for the superadmin,
-- who is set by hand and cannot be removed from the screens.
ALTER TABLE users ADD COLUMN admin_since text;
ALTER TABLE users ADD COLUMN admin_added_by integer REFERENCES users(id);

-- What administrators have done. An action in another service is written as
-- `requested` before the call and as `done` or `failed` after it, both under
-- one `request_ref`. The subject has no foreign key: an entry outlives it.
CREATE TABLE admin_actions (
  id integer PRIMARY KEY AUTOINCREMENT,
  administrator_id integer NOT NULL REFERENCES users(id),
  action text NOT NULL,
  subject_type text NOT NULL,
  subject_ref text NOT NULL,
  outcome text NOT NULL DEFAULT 'done',
  request_ref text,
  created_at text NOT NULL
);
CREATE INDEX admin_actions_subject ON admin_actions (subject_type, subject_ref, id);

-- One change is allowed: when an account is deleted, the entry that gave it
-- access stops naming the request from telar.org that the access answered.
CREATE TRIGGER admin_actions_no_update
BEFORE UPDATE ON admin_actions
FOR EACH ROW
WHEN NOT (
  OLD.action = 'access_given' AND NEW.request_ref IS NULL
  AND NEW.id = OLD.id AND NEW.administrator_id = OLD.administrator_id AND NEW.action = OLD.action
  AND NEW.subject_type = OLD.subject_type AND NEW.subject_ref = OLD.subject_ref
  AND NEW.outcome = OLD.outcome AND NEW.created_at = OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'admin_actions is append-only');
END;
CREATE TRIGGER admin_actions_no_delete
BEFORE DELETE ON admin_actions
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'admin_actions is append-only');
END;
