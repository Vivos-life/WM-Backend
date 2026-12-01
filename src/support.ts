// Support access, from the phone (the handoff's consent choice "Let support see my plan", for 24 hours). Turning it on
// sends the readable copy the phone makes for Download your data; the server keeps it sealed until the 24 hours end or the
// person turns it off, and the admin panel can show it meanwhile (src/admin.ts). The household records stay unread.
import type { FastifyInstance } from 'fastify';
import { userOf } from './auth.ts';
import type { Repo } from './repo.ts';

const text = (max: number) => ({ type: 'string', maxLength: max }) as const;
const strict = <P extends Record<string, unknown>>(properties: P, required: (keyof P & string)[]) =>
  ({ type: 'object', additionalProperties: false, required, properties }) as const;
// The copy's shape, as the phone builds it (mobile/src/figures/you.ts myData, with each section's title).
const row = strict({ l: text(500), v: text(2000), sub: text(500) }, ['l', 'v']);
const block = strict({ head: text(200), rows: { type: 'array', maxItems: 500, items: row } }, ['head', 'rows']);
const section = strict({ title: text(100), blocks: { type: 'array', maxItems: 50, items: block } }, [
  'title',
  'blocks',
]);
const copySchema = strict(
  { name: text(200), day: text(40), sections: { type: 'array', maxItems: 20, items: section } },
  ['name', 'day', 'sections'],
);

export const supportRoutes = (repo: Repo) => async (app: FastifyInstance) => {
  app.addHook('preHandler', async (req, reply) => {
    const user = await userOf(repo, req);
    if (!user) return reply.code(401).send({ error: 'signed_out' });
    req.user = user;
  });

  // On (or on again, with a fresh copy and a fresh 24 hours): when it ends.
  app.put<{ Body: { copy: unknown } }>(
    '/account/support-access',
    { schema: { body: strict({ copy: copySchema }, ['copy']) } },
    async (req) => ({ until: (await repo.startSupportAccess(req.user, JSON.stringify(req.body.copy))).toISOString() }),
  );

  // Whether it's on, for a phone that didn't turn it on itself.
  app.get('/account/support-access', async (req) => ({
    until: (await repo.supportUntil(req.user))?.toISOString() ?? null,
  }));

  // Off: the copy is deleted at once.
  app.delete('/account/support-access', async (req, reply) => {
    await repo.endSupportAccess(req.user);
    return reply.code(204).send();
  });
};
