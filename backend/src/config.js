import fs from 'node:fs';
import path from 'node:path';

/**
 * Lightweight .env loader (avoids external dotenv dependency for zero-setup runs).
 */
export function loadEnvFile(envPath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

export function getConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  return {
    port: Number(env.PORT || 4000),
    publicApiBaseUrl: (env.PUBLIC_API_BASE_URL || `http://localhost:${env.PORT || 4000}`).replace(/\/$/, ''),
    authSecret: env.AUTH_SECRET || 'dev-eventsync-secret-change-in-prod',
    databaseMode: env.DATABASE_MODE || 'local', // 'local' | 'supabase'
    localDbPath: env.LOCAL_DB_PATH || path.resolve(process.cwd(), 'data', 'eventsync-db.json'),
    storageMode: env.STORAGE_MODE || 'local', // 'local' | 'r2'
    localStorageDir: env.LOCAL_STORAGE_DIR || path.resolve(process.cwd(), 'data', 'storage'),
    supabase: {
      url: (env.SUPABASE_URL || '').replace(/\/$/, ''),
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    },
    r2: {
      accountId: env.R2_ACCOUNT_ID || '',
      accessKeyId: env.R2_ACCESS_KEY_ID || '',
      secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
      bucketName: env.R2_BUCKET_NAME || 'eventsync-media',
      region: env.R2_REGION || 'auto',
    },
    presignExpiresSeconds: Number(env.PRESIGN_EXPIRES_SECONDS || 300),
    guestDownloadUrlTtlSeconds: Number(env.GUEST_DOWNLOAD_URL_TTL_SECONDS || 300),
    hostDownloadUrlTtlSeconds: Number(env.HOST_DOWNLOAD_URL_TTL_SECONDS || 900),
    defaultEventQuotaBytes: Number(env.DEFAULT_EVENT_QUOTA_BYTES || 5 * 1024 * 1024 * 1024),
    maxImageBytes: Number(env.MAX_IMAGE_BYTES || 25 * 1024 * 1024),
    maxVideoBytes: Number(env.MAX_VIDEO_BYTES || 500 * 1024 * 1024),
    defaultUploadFlushMinutes: Number(env.DEFAULT_UPLOAD_FLUSH_MINUTES || 15),
    clockSkewToleranceSeconds: Number(env.CLOCK_SKEW_TOLERANCE_SECONDS || 120),
    eventWindowGraceMinutes: Number(env.EVENT_WINDOW_GRACE_MINUTES || 15),
    eventRetentionDays: Number(env.EVENT_RETENTION_DAYS || 30),
    allowedImageMimes: new Set([
      'image/jpeg',
      'image/png',
      'image/heic',
      'image/heif',
      'image/webp',
    ]),
    allowedVideoMimes: new Set([
      'video/mp4',
      'video/quicktime',
      'video/hevc',
      'video/webm',
    ]),
  };
}
