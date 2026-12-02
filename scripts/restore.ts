// npm run restore -- <database url> [backup name]: restores the newest backup (or the one named) into that database,
// replacing what's there. The database is named on purpose each time, never taken from .env, so a restore can't land on the
// live database by accident. Check one into an empty database first (PLAN.md phase 6).
import { loadBackupKey, restore } from '../src/backup.ts';
import { backupConfig } from '../src/config.ts';
import { s3Store } from '../src/photos.ts';

const [intoUrl, name] = process.argv.slice(2);
if (!intoUrl) throw new Error('Usage: npm run restore -- <database url> [backup name]');
const b = backupConfig();
const done = await restore({ name: name ?? null, intoUrl, key: loadBackupKey(b.keyFile), store: s3Store(b.store) });
console.log(`Restored ${done}.`);
