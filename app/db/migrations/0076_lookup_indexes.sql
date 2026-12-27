-- Indexes for three lookups that every page opening makes.
--
-- @version v1.5.8-beta
--
-- project_members is read by user to list a person's sites, and its unique
-- index starts with project_id, so it cannot serve that lookup.
-- project_config and project_landing are read by project and have no index on
-- it. Without these, D1 reads the whole table each time.
CREATE INDEX `project_members_user` ON `project_members` (`user_id`);
--> statement-breakpoint
CREATE INDEX `project_config_project` ON `project_config` (`project_id`);
--> statement-breakpoint
CREATE INDEX `project_landing_project` ON `project_landing` (`project_id`);
