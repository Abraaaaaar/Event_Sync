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
  const config = {
    production: env.NODE_ENV === 'production' || env.RENDER === 'true',
    port: Number(env.PORT || 4000),
    publicApiBaseUrl: (env.PUBLIC_API_BASE_URL || `http://localhost:${env.PORT || 4000}`).replace(/\/$/, ''),
    authSecret: env.AUTH_SECRET || 'dev-eventsync-secret-change-in-prod',
    databaseMode: env.DATABASE_MODE || 'local', // 'local' | 'supabase'
    localDbPath: env.LOCAL_DB_PATH || path.resolve(env.EVENTSYNC_DATA_DIR || path.join(process.cwd(), 'data'), 'eventsync-db.json'),
    storageMode: env.STORAGE_MODE || 'local', // 'local' | 'r2'
    localStorageDir: env.LOCAL_STORAGE_DIR || path.resolve(env.EVENTSYNC_DATA_DIR || path.join(process.cwd(), 'data'), 'storage'),
    googleWebClientId: (env.GOOGLE_WEB_CLIENT_ID || '').trim(),
    supabase: {
      url: (env.SUPABASE_URL || '').replace(/\/$/, ''),
      serviceRoleKey: env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '',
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
  validateConfig(config, env);
  return config;
}

function validateConfig(c, env) {
  function requireSetting(valid, name) {
    if (!valid) throw new Error('Missing or invalid configuration: ' + name);
  }
  function httpsOrigin(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === value;
    } catch { return false; }
  }
  requireSetting(['local', 'supabase'].includes(c.databaseMode), 'DATABASE_MODE');
  requireSetting(['local', 'r2'].includes(c.storageMode), 'STORAGE_MODE');
  try {
    const origin = new URL(c.publicApiBaseUrl);
    requireSetting(['https:', 'http:'].includes(origin.protocol) && origin.origin === c.publicApiBaseUrl, 'PUBLIC_API_BASE_URL');
  } catch { throw new Error('Invalid PUBLIC_API_BASE_URL'); }
  if (c.production) {
    requireSetting(env.DATABASE_MODE && env.STORAGE_MODE, 'DATABASE_MODE and STORAGE_MODE');
    requireSetting(c.authSecret.trim().length >= 32 && !['dev-eventsync-secret-change-in-prod', 'change-me-to-a-32-char-random-secret'].includes(c.authSecret), 'AUTH_SECRET');
    requireSetting(httpsOrigin(c.publicApiBaseUrl), 'PUBLIC_API_BASE_URL');
    if (c.databaseMode === 'local' || c.storageMode === 'local') {
      requireSetting(env.ALLOW_LOCAL_PERSISTENCE === 'true', 'ALLOW_LOCAL_PERSISTENCE');
    }
  }
  if (c.databaseMode === 'supabase') {
    requireSetting(httpsOrigin(c.supabase.url), 'SUPABASE_URL');
    requireSetting(!(env.SUPABASE_SECRET_KEY && env.SUPABASE_SERVICE_ROLE_KEY), 'choose one Supabase secret');
    const key = c.supabase.serviceRoleKey;
    let legacy = false;
    if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) {
      try { legacy = JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'service_role'; }
      catch { /* malformed legacy credential */ }
    }
    requireSetting(legacy || /^sb_secret_[A-Za-z0-9_-]{20,}$/.test(key), 'Supabase backend key');
  }
  if (c.storageMode === 'r2') {
    requireSetting(/^[a-f0-9]{32}$/i.test(c.r2.accountId), 'R2_ACCOUNT_ID');
    for (const name of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
      requireSetting(env[name]?.trim().length >= 16 && !/^(your-|<)|\s/.test(env[name]), name);
    }
    requireSetting(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.R2_BUCKET_NAME || ''), 'R2_BUCKET_NAME');
    requireSetting(c.r2.region === 'auto', 'R2_REGION');
  }
  requireSetting(Number.isInteger(c.presignExpiresSeconds) && c.presignExpiresSeconds >= 60 && c.presignExpiresSeconds <= 3600, 'PRESIGN_EXPIRES_SECONDS');
  for (const ttl of [c.guestDownloadUrlTtlSeconds, c.hostDownloadUrlTtlSeconds]) {
    requireSetting(Number.isInteger(ttl) && ttl > 0 && ttl <= 604800, 'download URL TTL');
  }
}
