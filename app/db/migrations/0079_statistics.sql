-- Permanent counts of activity: numbers and references only, never a title, a
-- name or any text. The references have no foreign key, so that deleting an
-- account or a site keeps its counts; the deletion replaces the reference with
-- a random one. `recovered` marks publishes read from GitHub history.
CREATE TABLE stat_days (
  id integer PRIMARY KEY AUTOINCREMENT,
  day text NOT NULL,
  person_ref text NOT NULL,
  site_ref text NOT NULL,
  items_edited integer NOT NULL DEFAULT 0,
  items_added integer NOT NULL DEFAULT 0,
  publishes integer NOT NULL DEFAULT 0,
  syncs integer NOT NULL DEFAULT 0,
  recovered integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX stat_days_unique ON stat_days (day, person_ref, site_ref, recovered);
CREATE INDEX stat_days_person ON stat_days (person_ref, day);
CREATE INDEX stat_days_site ON stat_days (site_ref, day);

CREATE TABLE stat_events (
  id integer PRIMARY KEY AUTOINCREMENT,
  day text NOT NULL,
  kind text NOT NULL,
  ref text NOT NULL
);
CREATE INDEX stat_events_kind_day ON stat_events (kind, day);
CREATE INDEX stat_events_ref ON stat_events (ref);

-- 1 once the entry is in `stat_days`. The copy of older entries takes the rows
-- still at 0, which makes it safe to run again.
ALTER TABLE activity_log ADD COLUMN counted integer NOT NULL DEFAULT 0;
