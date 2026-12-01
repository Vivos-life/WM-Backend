-- Support access (the handoff's consent choice "Let support see my plan", for 24 hours). While it's on, the phone has sent
-- a readable copy of the plan (the same as Download your data's), sealed here (place support-copy) until it ends; the
-- server sets the end, so a phone's clock can't stretch it. Each time support opens it, the view is kept.
CREATE TABLE support_access (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  copy    bytea NOT NULL,
  until   timestamptz NOT NULL
);

CREATE TABLE support_views (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  staff_id  text NOT NULL,
  viewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_views_by_user ON support_views (user_id, viewed_at);
