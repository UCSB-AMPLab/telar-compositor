-- Suspended accounts. `suspended_at` is set while a person may not sign in or
-- edit; `suspended_by` names the administrator who did it, and
-- `suspension_reason` is what that administrator wrote for the others. All
-- three are null for every other account. `sessions_from` is when the account
-- was last suspended or restored: a session cookie made before it is refused,
-- so a copied one does not work again.
ALTER TABLE users ADD COLUMN suspended_at text;
ALTER TABLE users ADD COLUMN suspended_by integer REFERENCES users(id);
ALTER TABLE users ADD COLUMN suspension_reason text;
ALTER TABLE users ADD COLUMN sessions_from text;
