// Backups (PLAN.md phase 6): the whole database, dumped by pg_dump, sealed with the backup key (AES-256-GCM, src/crypto.ts)
// and kept in a bucket off the server. Kept BACKUP_KEEP_DAYS, never more than 35, so a deleted account is gone from every
// backup within 35 days of leaving the database, as the privacy notice promises.
// The backup key is its own file, never the master key and never stored with the backups: a stolen backup without it is
// unreadable, and even with it the households inside stay sealed by the master key.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadKeys, open, seal } from './crypto.ts';
import type { PhotoStore } from './photos.ts';

const run = promisify(execFile);
export const PREFIX = 'backups/';
const AAD = 'what matters backup';
/** The longest a backup may be kept: the privacy notice's "from backups within a further 35 days". */
export const MAX_KEEP_DAYS = 35;

/** backups/wm-2026-12-03T03-00-00Z.dump: sortable, and the date it was taken is in its name. */
export const backupName = (at: Date) => `${PREFIX}wm-${at.toISOString().slice(0, 19).replace(/:/g, '-')}Z.dump`;
/** When a backup was taken, from its name; null for anything else in the bucket. */
export function takenAt(key: string): Date | null {
  const m = /^backups\/wm-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)Z\.dump$/.exec(key);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : null;
}
/** The backups older than keepDays, to delete. */
export function expired(keys: string[], now: Date, keepDays: number): string[] {
  const cut = now.getTime() - keepDays * 86_400_000;
  return keys.filter((k) => {
    const t = takenAt(k);
    return t !== null && t.getTime() < cut;
  });
}
/** The newest backup, or null. */
export const latest = (keys: string[]) =>
  keys
    .filter((k) => takenAt(k))
    .sort()
    .at(-1) ?? null;

export const sealBackup = (key: Buffer, dump: Buffer) => seal(key, dump, AAD);
export const openBackup = (key: Buffer, sealed: Buffer) => open(key, sealed, AAD);
/** The backup key: 32 random bytes in base64, alone in its file, like the master key's. */
export const loadBackupKey = (file: string) => loadKeys(file).master;

// ponytail: the dump is held in memory; stream it through the cipher once the database passes a few hundred MB.
const MAX_DUMP = 2 * 1024 ** 3;

/** Takes a backup now and removes the expired ones. Returns what it wrote and what it removed. */
export async function backUp(o: { databaseUrl: string; key: Buffer; store: PhotoStore; keepDays: number; now?: Date }) {
  const now = o.now ?? new Date();
  const { stdout } = await run('pg_dump', ['--format=custom', '--no-owner', o.databaseUrl], {
    encoding: 'buffer',
    maxBuffer: MAX_DUMP,
  });
  const name = backupName(now);
  await o.store.put(name, sealBackup(o.key, stdout));
  const old = expired(await o.store.list(PREFIX), now, o.keepDays);
  for (const k of old) await o.store.delete(k);
  return { name, bytes: stdout.length, removed: old };
}

/** Restores a backup (its name, or the newest) into the database at intoUrl, replacing what's there. */
export async function restore(o: { name: string | null; intoUrl: string; key: Buffer; store: PhotoStore }) {
  const name = o.name ?? latest(await o.store.list(PREFIX));
  if (!name) throw new Error('There are no backups');
  const sealed = await o.store.get(name);
  if (!sealed) throw new Error(`No backup called ${name}`);
  const dump = openBackup(o.key, sealed);
  // pg_restore reads the dump from stdin.
  await new Promise<void>((done, fail) => {
    const p = execFile(
      'pg_restore',
      ['--clean', '--if-exists', '--no-owner', '--single-transaction', '--dbname', o.intoUrl],
      (err) => (err ? fail(err) : done()),
    );
    p.stdin!.end(dump);
  });
  return name;
}
