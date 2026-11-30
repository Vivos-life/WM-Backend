-- Encryption at rest (src/crypto.ts): each account's data key, wrapped by the master key, and the email's lookup hash. The
-- sensitive text columns become bytes. Rows from before stay readable until repo.sealOld() seals them at the next start
-- (it fills data_key), so nothing is lost.
ALTER TABLE users ADD COLUMN data_key bytea, ADD COLUMN email_hash bytea UNIQUE;
-- Emails are compared by email_hash now, and normalised by the server (normEmail in src/auth.ts) before they're hashed.
ALTER TABLE users DROP CONSTRAINT users_email_key, DROP CONSTRAINT users_email_check;
ALTER TABLE users ALTER COLUMN email TYPE bytea USING convert_to(email, 'UTF8');
ALTER TABLE sessions ALTER COLUMN device TYPE bytea USING convert_to(device, 'UTF8');
ALTER TABLE complaints ALTER COLUMN body TYPE bytea USING convert_to(body, 'UTF8');
