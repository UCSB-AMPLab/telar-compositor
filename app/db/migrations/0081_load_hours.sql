-- One row for each hour of load, written by the load counter. `hour` is UTC,
-- as YYYY-MM-DDTHH. `save_ms` is null for an hour with no save.
CREATE TABLE stat_load_hours (
  hour text PRIMARY KEY,
  most_editing integer NOT NULL DEFAULT 0,
  refused integer NOT NULL DEFAULT 0,
  failed_publishes integer NOT NULL DEFAULT 0,
  save_ms integer
);
