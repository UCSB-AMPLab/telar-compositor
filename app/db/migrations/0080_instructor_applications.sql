-- Applications for instructor access. Status is 'waiting', 'approved',
-- 'declined' or 'withdrawn'. A deleted account keeps its `users` row as a
-- tombstone, so the account deletion deletes these rows itself.
CREATE TABLE instructor_applications (
  id integer PRIMARY KEY AUTOINCREMENT,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text NOT NULL,
  institution text,
  plan text NOT NULL,
  starts text,
  language text NOT NULL,
  status text NOT NULL DEFAULT 'waiting',
  note text,
  decided_by integer REFERENCES users(id),
  decided_at text,
  created_at text NOT NULL
);
CREATE UNIQUE INDEX instructor_applications_one_waiting
  ON instructor_applications (user_id) WHERE status = 'waiting';
CREATE INDEX instructor_applications_status ON instructor_applications (status, created_at);
