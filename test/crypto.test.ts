// Encryption at rest (src/crypto.ts, src/repo.ts lock): nothing a person gave is readable in the database or the photo store,
// a sealed value opens only for its own account and place, the wrong master key is refused, and old rows are sealed in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fresh, testKeyFile } from './helpers.ts';
import { loadKeys } from '../src/crypto.ts';
import { createRepo } from '../src/repo.ts';

const env = (s: string) => Buffer.from(s).toString('base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

test('everything a person gave is sealed at rest, and reads back through the API', async () => {
  const t = await fresh();
  try {
    await t.register();
    const s = (
      await t.call('POST', '/auth/login', { email: 'alex@example.com', password: 'correct horse', device: 'Pixel 9' })
    ).json();
    const auth = { authorization: 'Bearer ' + s.accessToken };
    await t.call('PUT', '/blobs/pf', { version: 0, envelope: env('{"pension":123456}') }, s.accessToken);
    await t.call('POST', '/complaints', { text: 'Secret grievance' }, s.accessToken);
    await t.app.inject({
      method: 'PUT',
      url: '/photos/a1b2c3d4-photo',
      payload: JPEG,
      headers: { 'content-type': 'image/jpeg', ...auth },
    });

    const raw = (
      await t.db.query<{ all: string }>(
        `SELECT concat_ws('|', (SELECT string_agg(encode(email, 'escape'), '') FROM users),
                             (SELECT string_agg(encode(device, 'escape'), '') FROM sessions),
                             (SELECT string_agg(encode(body, 'escape'), '') FROM complaints),
                             (SELECT string_agg(encode(envelope, 'escape'), '') FROM blobs)) AS all`,
      )
    ).rows[0].all;
    for (const plain of ['alex@example.com', 'Pixel 9', 'Secret grievance', 'pension', '123456', env('{"pension"')])
      assert.ok(!raw.includes(plain), plain + ' is not readable in the database');
    const photo = (await t.app.inject({ method: 'GET', url: '/photos/a1b2c3d4-photo', headers: auth })).rawPayload;
    assert.deepEqual(photo, JPEG, 'the photo comes back as sent');

    assert.equal(
      (await t.call('GET', '/blobs', undefined, s.accessToken)).json()[0].envelope,
      env('{"pension":123456}'),
    );
    assert.equal(
      (await t.call('GET', '/complaints', undefined, s.accessToken)).json().complaints[0].text,
      'Secret grievance',
    );
    const devices = (await t.call('GET', '/account/devices', undefined, s.accessToken)).json().devices;
    assert.ok(devices.some((d: { name: string }) => d.name === 'Pixel 9'));
  } finally {
    await t.close();
  }
});

test('the photo store holds sealed bytes, not the JPEG', async () => {
  const t = await fresh();
  try {
    const { accessToken } = await t.register();
    await t.app.inject({
      method: 'PUT',
      url: '/photos/a1b2c3d4-photo',
      payload: JPEG,
      headers: { 'content-type': 'image/jpeg', authorization: 'Bearer ' + accessToken },
    });
    const kept = (await t.photos.get(t.photos.keys()[0]))!;
    assert.notEqual(kept[0], 0xff);
    assert.ok(!kept.includes(JPEG.subarray(4)));
  } finally {
    await t.close();
  }
});

test('a sealed value opens only for its own account and place', async () => {
  const t = await fresh();
  try {
    const a = await t.register(),
      b = await t.register('sam@example.com');
    await t.call('PUT', '/blobs/pf', { version: 0, envelope: env('alex') }, a.accessToken);
    await t.call('PUT', '/blobs/plan', { version: 0, envelope: env('sam') }, b.accessToken);
    // Someone with the database copies Sam's record over Alex's, or moves Alex's pf into his plan.
    await t.db.query(
      `UPDATE blobs SET envelope = (SELECT envelope FROM blobs WHERE kind = 'plan')
       WHERE user_id = (SELECT user_id FROM blobs WHERE kind = 'pf')`,
    );
    assert.equal((await t.call('GET', '/blobs', undefined, a.accessToken)).statusCode, 500, 'refused, not shown');
  } finally {
    await t.close();
  }
});

test('another master key is refused', async () => {
  const t = await fresh();
  try {
    await t.register();
    const other = createRepo(t.db, loadKeys(testKeyFile())),
      { id } = (await createRepo(t.db, t.cfg.keys).userByEmail('alex@example.com'))!;
    await assert.rejects(other.emailOf(id), /different master key/);
    assert.equal(await other.userByEmail('alex@example.com'), null, 'the email lookup needs the same key');
  } finally {
    await t.close();
  }
});

test('accounts stored before encryption are sealed in place, once, and still work', async () => {
  const t = await fresh();
  try {
    // An account as migration 006 leaves one from before: plain bytes, no data key.
    const { accessToken } = await t.register();
    const repo = createRepo(t.db, t.cfg.keys),
      { id } = (await repo.userByEmail('alex@example.com'))!;
    await t.db.query(
      "UPDATE users SET email = convert_to('alex@example.com', 'UTF8'), email_hash = NULL, data_key = NULL WHERE id = $1",
      [id],
    );
    await t.db.query("INSERT INTO blobs (user_id, kind, version, envelope) VALUES ($1, 'cfg', 1, 'old record')", [id]);
    await t.db.query("INSERT INTO complaints (user_id, ref, body) VALUES ($1, 'WM-0', 'old complaint')", [id]);
    await t.db.query("UPDATE sessions SET device = 'Old phone' WHERE user_id = $1", [id]);

    assert.equal(await repo.sealOld(), 1);
    assert.equal(await repo.sealOld(), 0, 'nothing left to seal');
    assert.equal(await repo.emailOf(id), 'alex@example.com');
    assert.equal((await repo.blobs(id))[0].envelope.toString(), 'old record');
    assert.equal((await repo.complaintsOf(id))[0].body, 'old complaint');
    assert.equal((await t.call('GET', '/account/devices', undefined, accessToken)).json().devices[0].name, 'Old phone');
    assert.equal(
      (await t.call('POST', '/auth/login', { email: 'alex@example.com', password: 'correct horse' })).statusCode,
      200,
      'signs in by email again',
    );
    const raw = (await t.db.query<{ e: Buffer }>('SELECT email AS e FROM users')).rows[0].e;
    assert.ok(!raw.includes('alex'));
  } finally {
    await t.close();
  }
});
