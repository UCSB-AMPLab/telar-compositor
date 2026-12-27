-- Drop users.github_plan. Nothing reads or writes it, and no row holds a value.
--
-- @version v1.5.8-beta
--
-- A worker from v1.5.0-beta on does not name the column, so this can run while
-- one is live. An earlier worker names it at every sign-in and cannot run after.
ALTER TABLE users DROP COLUMN github_plan;
