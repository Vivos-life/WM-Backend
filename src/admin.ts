// The central Vivos admin panel's support contract (../admin/server/src/modules/support/contract.ts): complaints as
// tickets. Every request carries the panel's signature (../admin/server/src/lib/signing.ts) made with this app's secret
// (ADMIN_SIGNING_SECRET), is under 5 minutes old and is never seen twice; anything else is refused before a route runs.
// In production nginx also keeps /admin/ off the internet: the panel calls this app on the same server.
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { normEmail } from './auth.ts';
import { ACK_DAYS } from './complaints.ts';
import type { Config } from './config.ts';
import { complaintReplyMail, type Mailer } from './mail.ts';
import type { Repo } from './repo.ts';

const MAX_AGE_SECONDS = 300;
const REF = /^[A-Z0-9-]{3,40}$/;
const iso = (d: Date) => d.toISOString();
const dueBy = (at: Date) => iso(new Date(at.getTime() + ACK_DAYS * 86_400_000));
/** The JSON body the parser below kept as the signed string, or null. */
const json = (req: FastifyRequest): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(req.body as string);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
const staffIdOf = (b: Record<string, unknown> | null) =>
  typeof b?.staffId === 'string' && b.staffId.length > 0 && b.staffId.length <= 64 ? b.staffId : null;

export const adminRoutes = (repo: Repo, cfg: Config, mail: Mailer) => async (app: FastifyInstance) => {
  const secret = cfg.adminSecret;
  if (!secret) return; // no secret set: these routes don't exist (404)

  // The signature covers the exact bytes sent, so the body is kept as a string here and parsed by each route.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  app.addHook('preHandler', async (req, reply) => {
    const id = req.headers['vivos-id'],
      ts = req.headers['vivos-timestamp'],
      sig = req.headers['vivos-signature'];
    const fresh = typeof ts === 'string' && Math.abs(Date.now() / 1000 - Number(ts)) <= MAX_AGE_SECONDS;
    if (typeof id !== 'string' || id.length > 100 || !fresh || typeof sig !== 'string' || !sig.startsWith('v1,')) {
      return reply.code(401).send({ error: 'unsigned' });
    }
    const body = typeof req.body === 'string' ? req.body : '';
    const want = crypto.createHmac('sha256', secret).update(`${id}.${ts}.${req.method} ${req.url}.${body}`).digest();
    const got = Buffer.from(sig.slice(3), 'base64');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want))
      return reply.code(401).send({ error: 'unsigned' });
    // Checked last, so only correctly signed requests ever reach the table.
    if (!(await repo.firstAdminRequest(id))) return reply.code(401).send({ error: 'replayed' });
  });

  app.get<{ Querystring: { status?: string } }>('/admin/v1/support/tickets', async (req) => ({
    tickets: (await repo.complaintList(req.query.status === 'closed')).map((c) => ({
      ref: c.ref,
      status: c.closedAt ? 'closed' : 'open',
      receivedAt: iso(c.at),
      dueBy: dueBy(c.at),
      replies: c.replies,
    })),
  }));

  app.get<{ Params: { ref: string } }>('/admin/v1/support/tickets/:ref', async (req, reply) => {
    const c = REF.test(req.params.ref) ? await repo.complaintByRef(req.params.ref) : null;
    if (!c) return reply.code(404).send({ error: 'not_found' });
    return {
      ref: c.ref,
      status: c.closedAt ? 'closed' : 'open',
      receivedAt: iso(c.at),
      dueBy: dueBy(c.at),
      text: c.body,
      email: (await repo.contactOf(c.userId))?.email ?? '',
      replies: c.replies.map((r) => ({ at: iso(r.at), text: r.body, staffId: r.staffId })),
    };
  });

  // The team's reply: kept for the phone (GET /complaints) and the person is emailed that there is one.
  app.post<{ Params: { ref: string } }>('/admin/v1/support/tickets/:ref/replies', async (req, reply) => {
    const b = json(req),
      staffId = staffIdOf(b),
      text = typeof b?.text === 'string' ? b.text.trim() : '';
    if (!staffId || !text || text.length > 5000) return reply.code(400).send({ error: 'invalid' });
    if (!REF.test(req.params.ref)) return reply.code(404).send({ error: 'not_found' });
    const saved = await repo.addComplaintReply(req.params.ref, text, staffId);
    if (saved === 'missing') return reply.code(404).send({ error: 'not_found' });
    if (saved === 'closed') return reply.code(409).send({ error: 'closed' });
    const to = await repo.contactOf(saved.userId);
    if (to) {
      mail({ to: to.email, ...complaintReplyMail(req.params.ref, to.mood) }).catch((e: Error) =>
        req.log.error({ err: e.message, ref: req.params.ref }, 'complaint reply email failed'),
      );
    }
    return reply.code(201).send({ at: iso(saved.at), text, staffId });
  });

  app.post<{ Params: { ref: string } }>('/admin/v1/support/tickets/:ref/close', async (req, reply) => {
    if (!staffIdOf(json(req))) return reply.code(400).send({ error: 'invalid' });
    if (!REF.test(req.params.ref) || !(await repo.closeComplaint(req.params.ref))) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.code(204).send();
  });

  // Support access: the readable copy of the plan the person chose to show, while their 24 hours last. One answer for an
  // unknown email and for access that's off, so support can't use this to learn who has an account. Each view is kept.
  app.post('/admin/v1/support/access', async (req, reply) => {
    const b = json(req),
      staffId = staffIdOf(b),
      email = typeof b?.email === 'string' ? normEmail(b.email) : '';
    if (!staffId || !email || email.length > 320) return reply.code(400).send({ error: 'invalid' });
    const found = await repo.supportCopyFor(email, staffId);
    if (!found) return reply.code(404).send({ error: 'no_access' });
    req.log.info({ staffId }, 'support access view');
    return { email, until: iso(found.until), copy: JSON.parse(found.copy) };
  });
};
