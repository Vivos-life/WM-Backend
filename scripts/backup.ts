// npm run backup: a sealed backup of the database to the backup bucket, and the expired ones removed (src/backup.ts).
// On the server it runs every night from the systemd timer in deploy/.
import { backUp, loadBackupKey } from '../src/backup.ts';
import { backupConfig } from '../src/config.ts';
import { s3Store } from '../src/photos.ts';

const b = backupConfig();
const r = await backUp({
  databaseUrl: process.env.DATABASE_URL ?? '',
  key: loadBackupKey(b.keyFile),
  store: s3Store(b.store),
  keepDays: b.keepDays,
});
console.log(`Backed up ${r.name} (${r.bytes} bytes); removed ${r.removed.length} older than ${b.keepDays} days.`);
