-- Every account has its data key and email lookup: the rows from before encryption were sealed (1 Dec 2026), so the
-- start-up step that sealed them is gone, and nothing can be stored without them.
ALTER TABLE users ALTER COLUMN data_key SET NOT NULL, ALTER COLUMN email_hash SET NOT NULL;
