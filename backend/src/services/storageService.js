import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function encodeS3Path(key) {
  return key
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

/**
 * Generates an authentic AWS Signature Version 4 (SigV4) presigned URL for
 * Cloudflare R2 or any S3-compatible object store using only Node built-in crypto.
 */
export function generateS3PresignedUrl({
  method = 'PUT',
  endpointHost,
  bucketName,
  objectKey,
  accessKeyId,
  secretAccessKey,
  region = 'auto',
  expiresSeconds = 300,
  now = new Date(),
}) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalUri = `/${encodeRfc3986(bucketName)}/${encodeS3Path(objectKey)}`;

  const queryParams = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  };

  const canonicalQueryString = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k])}`)
    .join('&');

  const canonicalHeaders = `host:${endpointHost}\n`;
  const signedHeaders = 'host';
  const payloadHash = 'UNSIGNED-PAYLOAD';

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return `https://${endpointHost}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

export function sanitizeFilename(filename) {
  return String(filename || 'media.bin')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 80);
}

/**
 * Unified storage service supporting:
 *  - "r2": Cloudflare R2 via AWS SigV4 presigned URLs
 *  - "local": Local disk + HMAC-signed HTTP endpoints for zero-credential dev/test
 */
export function createStorageService(config) {
  if (!['local', 'r2'].includes(config.storageMode)) throw new Error('Invalid storage mode');
  if (config.storageMode === 'local') {
    fs.mkdirSync(config.localStorageDir, { recursive: true });
  }

  function signLocalUrl(method, objectKey, expiresSeconds = config.presignExpiresSeconds) {
    const exp = Math.floor(Date.now() / 1000) + expiresSeconds;
    const payload = `${method.toUpperCase()}:${objectKey}:${exp}`;
    const sig = crypto.createHmac('sha256', config.authSecret).update(payload).digest('hex');
    const encodedKey = encodeURIComponent(objectKey);
    const route = method.toUpperCase() === 'PUT' ? 'upload' : 'object';
    return `${config.publicApiBaseUrl}/storage/${route}/${encodedKey}?exp=${exp}&sig=${sig}`;
  }

  function verifyLocalSignature(method, objectKey, exp, sig) {
    const expNum = Number(exp);
    if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) {
      return false;
    }
    const payload = `${method.toUpperCase()}:${objectKey}:${expNum}`;
    const expected = crypto.createHmac('sha256', config.authSecret).update(payload).digest('hex');
    const a = Buffer.from(String(sig || ''));
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function resolveLocalPath(objectKey) {
    const safeRel = objectKey.replace(/^\/+/, '').replace(/\.\./g, '');
    const full = path.resolve(config.localStorageDir, safeRel);
    if (!full.startsWith(path.resolve(config.localStorageDir))) {
      throw new Error('Invalid storage path');
    }
    return full;
  }

  return {
    mode: config.storageMode,

    buildMediaKey(eventId, mediaId, filename) {
      return `events/${eventId}/originals/${mediaId}_${sanitizeFilename(filename)}`;
    },

    buildExportKey(eventId, timestamp = Date.now()) {
      return `events/${eventId}/exports/${eventId}_${timestamp}.zip`;
    },

    presignUpload(objectKey, expiresSeconds = config.presignExpiresSeconds) {
      if (config.storageMode === 'r2') {
        const endpointHost = `${config.r2.accountId}.r2.cloudflarestorage.com`;
        return generateS3PresignedUrl({
          method: 'PUT',
          endpointHost,
          bucketName: config.r2.bucketName,
          objectKey,
          accessKeyId: config.r2.accessKeyId,
          secretAccessKey: config.r2.secretAccessKey,
          region: config.r2.region,
          expiresSeconds,
        });
      }
      return signLocalUrl('PUT', objectKey, expiresSeconds);
    },

    presignDownload(objectKey, expiresSeconds = 900) {
      if (config.storageMode === 'r2') {
        const endpointHost = `${config.r2.accountId}.r2.cloudflarestorage.com`;
        return generateS3PresignedUrl({
          method: 'GET',
          endpointHost,
          bucketName: config.r2.bucketName,
          objectKey,
          accessKeyId: config.r2.accessKeyId,
          secretAccessKey: config.r2.secretAccessKey,
          region: config.r2.region,
          expiresSeconds,
        });
      }
      return signLocalUrl('GET', objectKey, expiresSeconds);
    },

    verifyLocalSignature,

    async openOriginal(key) {
      if (config.storageMode === 'local') return fs.createReadStream(resolveLocalPath(key));
      const res = await fetch(this.presignDownload(key));
      if (!res.ok || !res.body) throw new Error('Cannot retrieve original (' + res.status + ')');
      return Readable.fromWeb(res.body);
    },

    async writeLocalStream(key, input, limit = Infinity) {
      const dest = resolveLocalPath(key);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      const temp = dest + '.' + crypto.randomUUID() + '.part';
      let size = 0;
      async function* chunks() {
        for await (const chunk of input) {
          size += chunk.length;
          if (size > limit) throw Object.assign(new Error('Upload exceeds size limit'), {
            statusCode: 413, code: 'PAYLOAD_TOO_LARGE',
          });
          yield chunk;
        }
      }
      try {
        await pipeline(chunks(), fs.createWriteStream(temp, { flags: 'wx' }));
        await fs.promises.rename(temp, dest);
        return size;
      } finally {
        await fs.promises.rm(temp, { force: true });
      }
    },

    async saveArchive(key, stream, size) {
      if (config.storageMode === 'local') return this.writeLocalStream(key, stream);
      if (size > 5 * 1024 ** 3 - 5 * 1024 ** 2) {
        throw new Error('Archive exceeds the cloud single-upload limit. Export individual albums.');
      }
      const response = await fetch(this.presignUpload(key, 3600), {
        method: 'PUT', body: stream, duplex: 'half',
        headers: { 'Content-Type': 'application/zip', 'Content-Length': String(size) },
      });
      if (!response.ok) throw new Error('Cloud ZIP upload failed (' + response.status + ')');
      return size;
    },

    async putLocalObject(objectKey, buffer) {
      const fullPath = resolveLocalPath(objectKey);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      await fs.promises.writeFile(fullPath, buffer);
      return fullPath;
    },

    async getLocalObject(objectKey) {
      const fullPath = resolveLocalPath(objectKey);
      if (!fs.existsSync(fullPath)) return null;
      return fs.promises.readFile(fullPath);
    },

    async deleteLocalObject(objectKey) {
      const fullPath = resolveLocalPath(objectKey);
      if (fs.existsSync(fullPath)) {
        await fs.promises.unlink(fullPath);
      }
    },

    /**
     * Verifies object presence & size in R2 (or local storage) before confirming upload.
     */
    async headObject(objectKey, signal = AbortSignal.timeout(15000)) {
      if (config.storageMode === 'local') {
        const fullPath = resolveLocalPath(objectKey);
        if (!fs.existsSync(fullPath)) return { exists: false, sizeBytes: 0 };
        const stat = await fs.promises.stat(fullPath);
        return { exists: true, sizeBytes: stat.size };
      }
      const endpointHost = `${config.r2.accountId}.r2.cloudflarestorage.com`;
      const headUrl = generateS3PresignedUrl({
        method: 'HEAD',
        endpointHost,
        bucketName: config.r2.bucketName,
        objectKey,
        accessKeyId: config.r2.accessKeyId,
        secretAccessKey: config.r2.secretAccessKey,
        region: config.r2.region,
        expiresSeconds: 60,
      });
      const res = await fetch(headUrl, { method: 'HEAD', redirect: 'error', signal });
      if (res.status === 404) return { exists: false, sizeBytes: 0 };
      if (!res.ok) throw new Error(`R2 HEAD failed (${res.status})`);
      return { exists: true, sizeBytes: Number(res.headers.get('content-length') || 0) };
    },

    /**
     * Deletes an object from local disk or Cloudflare R2.
     */
    async deleteObject(objectKey) {
      if (!objectKey) return;
      if (config.storageMode === 'local') {
        await this.deleteLocalObject(objectKey);
        return;
      }
      const endpointHost = `${config.r2.accountId}.r2.cloudflarestorage.com`;
      const deleteUrl = generateS3PresignedUrl({
        method: 'DELETE',
        endpointHost,
        bucketName: config.r2.bucketName,
        objectKey,
        accessKeyId: config.r2.accessKeyId,
        secretAccessKey: config.r2.secretAccessKey,
        region: config.r2.region,
        expiresSeconds: 60,
      });
      const result = await fetch(deleteUrl, { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!result.ok && result.status !== 404) throw new Error('Cloud removal failed (' + result.status + ')');
    },
  };
}
