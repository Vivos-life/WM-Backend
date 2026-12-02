// Backups: sealed, kept no longer than 35 days, and a real round trip through pg_dump and pg_restore on the test database.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fresh } from './helpers.ts';
import {
  backUp,
  backupName,
  expired,
  latest,
  MAX_KEEP_DAYS,
  openBackup,
  PREFIX,
  restore,
  sealBackup,
  takenAt,
} from '../src/backup.ts';
import { backupConfig } from '../src/config.ts';
import { memoryStore } from '../src/photos.ts';

test('names carry their date; only backups older than the kept days expire', () => {
  const at = new Date('2026-12-03T03:00:05Z');
  assert.equal(backupName(at), 'backups/wm-2026-12-03T03-00-05Z.dump');
  assert.deepEqual(takenAt(backupName(at)), at);
  assert.equal(takenAt('backups/notes.txt'), null);
  const day = (d: number) => backupName(new Date(at.getTime() - d * 86_400_000));
  const keys = [day(0), day(34), day(35.5), day(60), 'backups/notes.txt', 'u/someone/photo.jpg'];
  assert.deepEqual(expired(keys, at, 35), [day(35.5), day(60)]);
  assert.equal(latest(keys), day(0));
  assert.equal(latest(['backups/notes.txt']), null);
});

test('no more than 35 days can be kept, as the privacy notice promises', () => {
  assert.equal(MAX_KEEP_DAYS, 35);
  const was = { ...process.env };
  Object.assign(process.env, { BACKUP_S3_URL: 'https://x/b', BACKUP_S3_KEY_ID: 'k', BACKUP_S3_SECRET: 's' });
  process.env.BACKUP_KEY_FILE = 'unused';
  try {
    process.env.BACKUP_KEEP_DAYS = '36';
    assert.throws(() => backupConfig(), /35 at most/);
    process.env.BACKUP_KEEP_DAYS = '35';
    assert.equal(backupConfig().keepDays, 35);
  } finally {
    process.env = was;
  }
});

test('a backup is sealed: unreadable in the bucket, and only its own key opens it', () => {
  const key = crypto.randomBytes(32),
    dump = Buffer.from('alex@example.com and the household');
  const sealed = sealBackup(key, dump);
  assert.ok(!sealed.includes(Buffer.from('alex@example.com')));
  assert.deepEqual(openBackup(key, sealed), dump);
  assert.throws(() => openBackup(crypto.randomBytes(32), sealed));
});

test('back up, lose the account, restore it: it signs in again; old backups are removed', async () => {
  const t = await fresh();
  try {
    await t.register('restore@example.com');
    const url = process.env.TEST_DATABASE_URL!,
      key = crypto.randomBytes(32),
      store = memoryStore(),
      now = new Date('2026-12-03T03:00:00Z');
    // A backup from 40 days ago is past keeping; one from 10 days ago isn't.
    const old = backupName(new Date(now.getTime() - 40 * 86_400_000)),
      recent = backupName(new Date(now.getTime() - 10 * 86_400_000));
    await store.put(old, Buffer.from('x'));
    await store.put(recent, Buffer.from('x'));

    const r = await backUp({ databaseUrl: url, key, store, keepDays: 35, now });
    assert.deepEqual(r.removed, [old]);
    assert.deepEqual((await store.list(PREFIX)).sort(), [recent, backupName(now)].sort());

    const signIn = () => t.call('POST', '/auth/login', { email: 'restore@example.com', password: 'correct horse' });
    assert.equal((await signIn()).statusCode, 200);
    await t.db.query('TRUNCATE users CASCADE');
    assert.notEqual((await signIn()).statusCode, 200, 'the account is gone');

    assert.equal(await restore({ name: null, intoUrl: url, key, store }), backupName(now), 'the newest');
    assert.equal((await signIn()).statusCode, 200, 'back after the restore');
  } finally {
    await t.close();
  }
});
