// Membership (owner, 3 Dec 2026: free for everyone until one day, three months after launch, then £4.99 a month through the
// App Store or Google Play, no free period for anyone joining later; the handoff's rules otherwise:
// read-only when it ends, where seeing, correcting, downloading and deleting still work and only adding stops). Paid
// membership comes from RevenueCat: the server asks RevenueCat's API itself, after a purchase on the phone or when RevenueCat's
// webhook says something changed, so a phone can't claim to have paid. One status here drives both what the phone shows and
// whether it may add.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { userOf } from './auth.ts';
import type { Config } from './config.ts';
import type { Repo } from './repo.ts';

/** The RevenueCat entitlement a paid membership unlocks (set up under that id in RevenueCat). */
export const ENTITLEMENT = 'member';
const DAY = 86_400_000;

export type Paid = { until: Date | null; willRenew: boolean; store: string | null; product: string | null };
export type Status = 'off' | 'trial' | 'ending' | 'member' | 'cancelled' | 'ended';

/** Where a person stands. freeUntil null: membership isn't switched on yet, so everyone can add. */
export function membershipOf(now: Date, freeUntil: Date | null, paid: Paid | null) {
  if (freeUntil === null) return { status: 'off' as Status, freeUntil: null, paidUntil: null, canAdd: true };
  const paidUntil = paid?.until && paid.until > now ? paid.until : null;
  const status: Status = paidUntil
    ? paid!.willRenew
      ? 'member'
      : 'cancelled'
    : now < freeUntil
      ? freeUntil.getTime() - now.getTime() <= 7 * DAY
        ? 'ending'
        : 'trial'
      : 'ended';
  return { status, freeUntil, paidUntil, canAdd: status !== 'ended' };
}

/** RevenueCat's view of one person (its subscriber API, v1): the member entitlement's end and whether it will renew. */
export async function paidFromRevenueCat(
  secretKey: string,
  userId: string,
  fetcher: typeof fetch = fetch,
): Promise<Paid> {
  const res = await fetcher(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
    headers: { authorization: 'Bearer ' + secretKey, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error('RevenueCat answered ' + res.status);
  type Sub = { expires_date?: string | null; unsubscribe_detected_at?: string | null; store?: string };
  const body = (await res.json()) as {
    subscriber?: {
      entitlements?: Record<string, { expires_date?: string | null; product_identifier?: string }>;
      subscriptions?: Record<string, Sub>;
    };
  };
  const ent = body.subscriber?.entitlements?.[ENTITLEMENT];
  if (!ent) return { until: null, willRenew: false, store: null, product: null };
  const sub = ent.product_identifier ? body.subscriber?.subscriptions?.[ent.product_identifier] : undefined;
  return {
    // No end date is a lifetime grant (from RevenueCat's dashboard): treat it as far ahead.
    until: ent.expires_date ? new Date(ent.expires_date) : new Date('9999-12-31T00:00:00Z'),
    willRenew: !!sub && !sub.unsubscribe_detected_at,
    store: sub?.store ?? null,
    product: ent.product_identifier ?? null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const membershipRoutes =
  (repo: Repo, cfg: Config, fetcher: typeof fetch = fetch) =>
  async (app: FastifyInstance) => {
    const rc = cfg.revenueCat;
    /** The person's status now, from what's stored. null: no such account. */
    const statusOf = async (userId: string) => {
      const a = await repo.accountOf(userId);
      if (!a) return null;
      return membershipOf(new Date(), cfg.freeUntil, await repo.paidOf(userId));
    };
    /** Asks RevenueCat and keeps the answer. */
    const sync = async (userId: string) => {
      if (rc) await repo.setPaid(userId, await paidFromRevenueCat(rc.secretKey, userId, fetcher));
    };
    const view = (userId: string, m: NonNullable<Awaited<ReturnType<typeof statusOf>>>) => ({
      // The phone signs in to RevenueCat with this id, so RevenueCat's webhook names the same person.
      appUserId: userId,
      status: m.status,
      freeUntil: iso(m.freeUntil),
      paidUntil: iso(m.paidUntil),
      canAdd: m.canAdd,
    });

    // The terms, for anyone (the phone's first screens come before sign-in): whether membership is on, and until when it's free.
    app.get('/membership/terms', async () => ({ freeUntil: iso(cfg.freeUntil) }));

    app.get('/account/membership', async (req, reply) => {
      const userId = await userOf(repo, req);
      if (!userId) return reply.code(401).send({ error: 'signed_out' });
      return view(userId, (await statusOf(userId))!);
    });

    // After a purchase, a restore or a cancel on the phone: the server checks with RevenueCat rather than trusting the phone.
    app.post(
      '/account/membership/refresh',
      { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
      async (req, reply) => {
        const userId = await userOf(repo, req);
        if (!userId) return reply.code(401).send({ error: 'signed_out' });
        try {
          await sync(userId);
        } catch (e) {
          req.log.error({ err: (e as Error).message }, 'revenuecat check failed');
          return reply.code(502).send({ error: 'billing_unavailable' });
        }
        return view(userId, (await statusOf(userId))!);
      },
    );

    // RevenueCat's webhook: something changed for these people (a purchase, renewal, cancellation, expiry, transfer).
    // Authorised by the header value set in RevenueCat; the event's own fields are only a hint of whom to check.
    app.post<{ Body: { event?: { app_user_id?: unknown; transferred_from?: unknown; transferred_to?: unknown } } }>(
      '/webhooks/revenuecat',
      async (req, reply) => {
        const auth = req.headers.authorization ?? '';
        if (
          !rc ||
          auth.length !== rc.webhookAuth.length ||
          !crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(rc.webhookAuth))
        ) {
          return reply.code(401).send({ error: 'unauthorised' });
        }
        const e = req.body?.event ?? {};
        const ids = [
          e.app_user_id,
          ...[e.transferred_from, e.transferred_to].flatMap((x) => (Array.isArray(x) ? x : [])),
        ];
        // Anonymous RevenueCat ids ($RCAnonymousID:...) and unknown people are skipped; 200 so RevenueCat doesn't retry them.
        for (const id of new Set(ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))) {
          if (await repo.accountOf(id)) await sync(id); // a failure here answers 500, so RevenueCat retries
        }
        return reply.code(200).send({ ok: true });
      },
    );
  };
