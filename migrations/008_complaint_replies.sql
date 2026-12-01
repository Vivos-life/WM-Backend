-- Complaints are answered from the central Vivos admin panel (../admin): open until the team closes one, with the team's
-- replies, sealed like the complaint (place complaint-reply). staff_id is the admin panel's own id for whoever replied.
ALTER TABLE complaints ADD COLUMN closed_at timestamptz;

CREATE TABLE complaint_replies (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  body         bytea NOT NULL,
  staff_id     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX complaint_replies_by_complaint ON complaint_replies (complaint_id, created_at);

-- Each signed admin request's id, kept past the 5 minutes a signature is accepted for, so none is used twice.
CREATE TABLE admin_requests (
  id      text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
