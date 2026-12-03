import { loadKeys } from './crypto.ts';

// Every setting the server reads, from the environment (documented in .env.example). Missing or bad values stop the server at start.
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing ${k} (see .env.example)`);
  return v;
};
const int = (k: string, d: number) => {
  const v = Number(process.env[k] ?? d);
  if (!Number.isInteger(v) || v <= 0) throw new Error(`${k} must be a positive whole number`);
  return v;
};
/** A day (YYYY-MM-DD) as midnight UTC at its start; empty: null. */
const day = (k: string) => {
  const v = process.env[k];
  if (!v) return null;
  const d = new Date(v + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v)
    throw new Error(`${k} must be a date, YYYY-MM-DD`);
  return d;
};

/** People's own photos: a private Cloudflare R2 bucket and a token that can read and write only it. */
export const r2Config = () => ({
  account: need('R2_ACCOUNT_ID'),
  keyId: need('R2_ACCESS_KEY_ID'),
  secret: need('R2_SECRET_ACCESS_KEY'),
  bucket: need('R2_BUCKET'),
  // A bucket made in a jurisdiction (eu, fedramp) has its own address; empty for the default.
  jurisdiction: process.env.R2_JURISDICTION ?? '',
});

/** Backups (src/backup.ts): read only by the backup and restore commands, so the server starts without them. The bucket
 *  is any S3-compatible one (BACKUP_S3_URL is its address); keep it off this server, and in the UK if the notice says so. */
export function backupConfig() {
  const keepDays = int('BACKUP_KEEP_DAYS', 35);
  if (keepDays > 35)
    throw new Error('BACKUP_KEEP_DAYS can be 35 at most: the privacy notice promises removal within 35 days');
  return {
    store: {
      base: need('BACKUP_S3_URL'),
      keyId: need('BACKUP_S3_KEY_ID'),
      secret: need('BACKUP_S3_SECRET'),
      region: process.env.BACKUP_S3_REGION || 'auto',
    },
    keyFile: need('BACKUP_KEY_FILE'),
    keepDays,
  };
}

/** The admin panel's signing secret for this app (32 bytes, base64), or null when the admin routes are off. */
const adminSecret = () => {
  const v = process.env.ADMIN_SIGNING_SECRET;
  if (!v) return null;
  const b = Buffer.from(v, 'base64');
  if (b.length !== 32)
    throw new Error('ADMIN_SIGNING_SECRET must be the 32 byte secret the admin panel showed (base64)');
  return b;
};

/** RevenueCat (paid membership): its secret API key and the webhook's Authorization header value; null when not set up. */
const revenueCat = () => {
  const secretKey = process.env.REVENUECAT_SECRET_KEY,
    webhookAuth = process.env.REVENUECAT_WEBHOOK_AUTH;
  if (!secretKey && !webhookAuth) return null;
  if (!secretKey || !webhookAuth)
    throw new Error('Set both REVENUECAT_SECRET_KEY and REVENUECAT_WEBHOOK_AUTH, or neither');
  return { secretKey, webhookAuth };
};

export function loadConfig(env: 'app' | 'test' = 'app') {
  return {
    databaseUrl: need(env === 'test' ? 'TEST_DATABASE_URL' : 'DATABASE_URL'),
    host: process.env.HOST ?? '127.0.0.1',
    port: int('PORT', 3100),
    smtp: {
      host: need('SMTP_HOST'),
      port: int('SMTP_PORT', 587),
      user: need('SMTP_USER'),
      pass: need('SMTP_PASS'),
    },
    mailFrom: need('MAIL_FROM'),
    complaintsTo: need('COMPLAINTS_TO'),
    adminSecret: adminSecret(),
    revenueCat: revenueCat(),
    // The day membership starts charging, the same for everyone (owner, 3 Dec 2026: three months free from launch, no free
    // period after). Empty: membership isn't switched on, everyone can add, and the phone shows nothing about it.
    freeUntil: day('MEMBERSHIP_FREE_UNTIL'),
    resetMs: int('RESET_CODE_MINUTES', 15) * 60_000,
    accessMs: int('ACCESS_TOKEN_MINUTES', 15) * 60_000,
    refreshMs: int('REFRESH_TOKEN_DAYS', 30) * 86_400_000,
    r2: r2Config(),
    // Encryption at rest (src/crypto.ts): without the master key the server won't start.
    keys: loadKeys(need('MASTER_KEY_FILE')),
  };
}
export type Config = ReturnType<typeof loadConfig>;
