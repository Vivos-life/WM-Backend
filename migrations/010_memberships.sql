-- Paid membership, as RevenueCat last reported it (src/membership.ts asks RevenueCat itself, never trusting the phone).
-- The free period isn't stored: it runs from users.created_at for MEMBERSHIP_FREE_MONTHS.
CREATE TABLE memberships (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  paid_until timestamptz,
  will_renew boolean NOT NULL DEFAULT false,
  store      text,
  product    text,
  checked_at timestamptz NOT NULL DEFAULT now()
);
