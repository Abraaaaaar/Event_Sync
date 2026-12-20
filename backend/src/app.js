import crypto from 'node:crypto';
import { createAuthService } from './services/authService.js';
import { validateEventWindow, validateMediaUploadConstraints } from './services/eventWindow.js';
import { createStorageService } from './services/storageService.js';
import { buildZipBuffer } from './services/zipExporter.js';
import { createRepository } from './repositories/index.js';

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateInviteCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i++) {
    code += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return code;
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request payload too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

async function readRawBody(req, maxBytes = 550 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Upload payload exceeds limit'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

/**
 * Creates the EventSync HTTP request handler with injected config/repo/storage
 * so both the standalone server and automated tests can mount it cleanly.
 */
export function createApp({ config, repo, storage, auth } = {}) {
  const repository = repo || createRepository(config);
  const storageService = storage || createStorageService(config);
  const authService = auth || createAuthService(config.authSecret);

  function requireAuth(req, expectedRole) {
    const token = authService.extractBearer(req.headers.authorization);
    if (!token) {
      throw Object.assign(new Error('Missing Bearer token'), { statusCode: 401 });
    }
    let claims;
    try {
      claims = authService.verifyToken(token);
    } catch (err) {
      throw Object.assign(new Error(err.message), { statusCode: 401 });
    }
    if (expectedRole && claims.role !== expectedRole) {
      throw Object.assign(new Error(`Requires ${expectedRole} role`), { statusCode: 403 });
    }
    return claims;
  }

  return async function handleRequest(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const url = new URL(req.url, config.publicApiBaseUrl);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();

    try {
      // 0. Health Check
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          status: 'ok',
          databaseMode: config.databaseMode,
          storageMode: config.storageMode,
          timestamp: new Date().toISOString(),
        });
      }

      // 1. Host Authentication (MVP email/displayName token issuer; pair with Supabase Auth in prod)
      if (method === 'POST' && pathname === '/auth/host') {
        const { email, displayName } = await readJsonBody(req);
        if (!email || !String(email).includes('@')) {
          return sendJson(res, 400, { error: 'A valid email is required.' });
        }
        const host = await repository.upsertHost({ email, displayName });
        const token = authService.signHostToken(host);
        return sendJson(res, 200, { host, token });
      }

      // 2. POST /events — Host creates event with title, start/end window, invite code & QR payload
      if (method === 'POST' && pathname === '/events') {
        const claims = requireAuth(req, 'host');
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        if (title.length < 2 || title.length > 120) {
          return sendJson(res, 400, { error: 'Event title must be between 2 and 120 characters.' });
        }

        const startsAt = body.startsAt || body.starts_at;
        const endsAt = body.endsAt || body.ends_at;
        const startsMs = Date.parse(startsAt);
        const endsMs = Date.parse(endsAt);
        if (Number.isNaN(startsMs) || Number.isNaN(endsMs) || endsMs <= startsMs) {
          return sendJson(res, 400, { error: 'Valid startsAt and endsAt timestamps are required (endsAt > startsAt).' });
        }

        const retentionDays = Number(body.retentionDays || config.eventRetentionDays);
        const expiresAt = new Date(endsMs + retentionDays * 86400 * 1000).toISOString();
        const maxStorageBytes = Number(body.maxStorageBytes || config.defaultEventQuotaBytes);

        // Ensure unique invite code
        let inviteCode = generateInviteCode(6);
        while (await repository.getEventByInviteCode(inviteCode)) {
          inviteCode = generateInviteCode(6);
        }

        const event = await repository.createEvent({
          host_id: claims.sub,
          title,
          description: String(body.description || ''),
          invite_code: inviteCode,
          starts_at: new Date(startsMs).toISOString(),
          ends_at: new Date(endsMs).toISOString(),
          expires_at: expiresAt,
          max_storage_bytes: maxStorageBytes,
        });

        return sendJson(res, 201, {
          event,
          inviteCode: event.invite_code,
          qrPayload: `eventsync://join/${event.invite_code}`,
          webFallbackUrl: `${config.publicApiBaseUrl}/join/${event.invite_code}`,
        });
      }

      // 3. POST /events/:code/join — Guest joins anonymously or with displayName
      const joinMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/join$/);
      if (method === 'POST' && joinMatch) {
        const code = joinMatch[1];
        const event = await repository.getEventByInviteCode(code);
        if (!event) {
          return sendJson(res, 404, { error: 'Invalid invite code. Event not found.' });
        }
        if (event.status === 'archived' || Date.now() > Date.parse(event.expires_at)) {
          return sendJson(res, 403, { error: 'This event has ended and is no longer accepting guests.' });
        }

        const body = await readJsonBody(req);
        const displayName = String(body.displayName || 'Anonymous Guest').trim().slice(0, 60);
        const participant = await repository.addParticipant({
          eventId: event.id,
          displayName,
          deviceFingerprint: body.deviceFingerprint || null,
        });

        const token = authService.signGuestToken(participant, event);
        return sendJson(res, 200, {
          token,
          participant,
          event: {
            id: event.id,
            title: event.title,
            invite_code: event.invite_code,
            starts_at: event.starts_at,
            ends_at: event.ends_at,
            expires_at: event.expires_at,
            max_storage_bytes: event.max_storage_bytes,
            used_storage_bytes: event.used_storage_bytes,
          },
        });
      }

      // 4. POST /media/presign — Validates active window, MIME, quota, dedupe & returns presigned PUT URL
      if (method === 'POST' && pathname === '/media/presign') {
        const claims = requireAuth(req);
        const body = await readJsonBody(req);
        const eventId = claims.role === 'guest' ? claims.eventId : body.eventId;
        if (!eventId) {
          return sendJson(res, 400, { error: 'eventId is required.' });
        }

        const event = await repository.getEventById(eventId);
        const windowCheck = validateEventWindow({
          event,
          capturedAt: body.capturedAt || body.captured_at,
          graceMinutes: config.eventWindowGraceMinutes,
        });
        if (!windowCheck.valid) {
          return sendJson(res, windowCheck.code === 'EVENT_NOT_FOUND' ? 404 : 403, {
            code: windowCheck.code,
            error: windowCheck.message,
          });
        }

        const mimeType = body.mimeType || body.mime_type;
        const sizeBytes = body.sizeBytes || body.size_bytes;
        const sha256Hash = String(body.sha256Hash || body.sha256_hash || '').trim().toLowerCase();
        const filename = body.filename || body.original_filename || 'capture.jpg';

        if (!sha256Hash || sha256Hash.length < 16) {
          return sendJson(res, 400, { error: 'A valid sha256Hash is required for deduplication.' });
        }

        // Deduplication check: skip re-upload if already completed
        const existing = await repository.findMediaByHash(event.id, sha256Hash);
        if (existing && existing.upload_status === 'completed') {
          return sendJson(res, 200, {
            duplicate: true,
            mediaId: existing.id,
            asset: existing,
          });
        }

        const constraintCheck = validateMediaUploadConstraints({
          event,
          mimeType,
          sizeBytes,
          config,
        });
        if (!constraintCheck.valid) {
          return sendJson(res, constraintCheck.code === 'EVENT_QUOTA_EXCEEDED' ? 413 : 400, {
            code: constraintCheck.code,
            error: constraintCheck.message,
          });
        }

        const mediaId = existing ? existing.id : crypto.randomUUID();
        const storageKey = existing ? existing.storage_key : storageService.buildMediaKey(event.id, mediaId, filename);

        if (!existing) {
          await repository.createMediaAsset({
            id: mediaId,
            event_id: event.id,
            participant_id: claims.sub,
            storage_key: storageKey,
            original_filename: filename,
            mime_type: String(mimeType).toLowerCase(),
            size_bytes: Number(sizeBytes),
            sha256_hash: sha256Hash,
            captured_at: new Date(Date.parse(body.capturedAt || body.captured_at || new Date().toISOString())).toISOString(),
          });
        }

        const uploadUrl = storageService.presignUpload(storageKey, config.presignExpiresSeconds);
        return sendJson(res, 200, {
          duplicate: false,
          mediaId,
          storageKey,
          uploadUrl,
          method: 'PUT',
          expiresInSeconds: config.presignExpiresSeconds,
          headers: {
            'Content-Type': String(mimeType).toLowerCase(),
          },
        });
      }

      // 5. POST /media/confirm — Marks upload complete & updates event storage usage
      if (method === 'POST' && pathname === '/media/confirm') {
        const claims = requireAuth(req);
        const body = await readJsonBody(req);
        const mediaId = body.mediaId || body.media_id;
        if (!mediaId) {
          return sendJson(res, 400, { error: 'mediaId is required.' });
        }

        const asset = await repository.getMediaAssetById(mediaId);
        if (!asset) {
          return sendJson(res, 404, { error: 'Media asset not found.' });
        }
        if (claims.role === 'guest' && asset.event_id !== claims.eventId) {
          return sendJson(res, 403, { error: 'Guest token does not match media event.' });
        }

        const confirmed = await repository.confirmMediaAsset(mediaId, {
          width: body.width,
          height: body.height,
          durationMs: body.durationMs,
          thumbnailKey: body.thumbnailKey,
        });

        return sendJson(res, 200, {
          asset: confirmed,
          downloadUrl: storageService.presignDownload(confirmed.storage_key),
        });
      }

      // 6. GET /events/:id/media — Host views gallery with signed URLs
      const mediaListMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/media$/);
      if (method === 'GET' && mediaListMatch) {
        const claims = requireAuth(req, 'host');
        const eventId = mediaListMatch[1];
        const event = await repository.getEventById(eventId);
        if (!event) {
          return sendJson(res, 404, { error: 'Event not found.' });
        }
        if (event.host_id !== claims.sub) {
          return sendJson(res, 403, { error: 'Only the event host can view this gallery.' });
        }

        const assets = await repository.listEventMedia(eventId);
        const enriched = assets.map((asset) => ({
          ...asset,
          downloadUrl: storageService.presignDownload(asset.storage_key),
          thumbnailUrl: asset.thumbnail_key
            ? storageService.presignDownload(asset.thumbnail_key)
            : storageService.presignDownload(asset.storage_key),
        }));

        return sendJson(res, 200, {
          event,
          count: enriched.length,
          media: enriched,
        });
      }

      // 7. DELETE /events/:id/media/:mediaId — Host moderates/deletes unwanted media
      const mediaDeleteMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/media\/([A-Za-z0-9_-]+)$/);
      if (method === 'DELETE' && mediaDeleteMatch) {
        const claims = requireAuth(req, 'host');
        const [, eventId, mediaId] = mediaDeleteMatch;
        const event = await repository.getEventById(eventId);
        if (!event) return sendJson(res, 404, { error: 'Event not found.' });
        if (event.host_id !== claims.sub) return sendJson(res, 403, { error: 'Forbidden.' });

        const deleted = await repository.deleteMediaAsset(eventId, mediaId);
        if (!deleted) return sendJson(res, 404, { error: 'Media asset not found.' });

        if (storageService.mode === 'local') {
          await storageService.deleteLocalObject(deleted.storage_key);
        }

        return sendJson(res, 200, { deleted: true, mediaId: deleted.id });
      }

      // 8. POST /events/:id/export — Host triggers bulk ZIP export of all approved media
      const exportMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/export$/);
      if (method === 'POST' && exportMatch) {
        const claims = requireAuth(req, 'host');
        const eventId = exportMatch[1];
        const event = await repository.getEventById(eventId);
        if (!event) return sendJson(res, 404, { error: 'Event not found.' });
        if (event.host_id !== claims.sub) return sendJson(res, 403, { error: 'Forbidden.' });

        const assets = await repository.listEventMedia(eventId);
        if (assets.length === 0) {
          return sendJson(res, 400, { error: 'No completed media available to export.' });
        }

        if (storageService.mode === 'local') {
          const entries = [];
          for (const asset of assets) {
            const buf = await storageService.getLocalObject(asset.storage_key);
            if (buf) {
              entries.push({
                name: `${asset.id.slice(0, 8)}_${asset.original_filename}`,
                data: buf,
              });
            }
          }
          const zipBuffer = buildZipBuffer(entries);
          const exportKey = storageService.buildExportKey(eventId);
          await storageService.putLocalObject(exportKey, zipBuffer);
          const downloadUrl = storageService.presignDownload(exportKey, 3600);

          return sendJson(res, 200, {
            status: 'ready',
            fileCount: entries.length,
            zipSizeBytes: zipBuffer.length,
            exportKey,
            downloadUrl,
          });
        }

        // In R2 production mode, return signed download manifest or async export job
        return sendJson(res, 202, {
          status: 'manifest_ready',
          fileCount: assets.length,
          files: assets.map((a) => ({
            id: a.id,
            filename: a.original_filename,
            sizeBytes: a.size_bytes,
            downloadUrl: storageService.presignDownload(a.storage_key, 3600),
          })),
        });
      }

      // 9. Local Storage Signed Direct Upload & Download Endpoints (for local dev/test)
      const localPutMatch = pathname.match(/^\/storage\/upload\/(.+)$/);
      if (method === 'PUT' && localPutMatch && storageService.mode === 'local') {
        const objectKey = decodeURIComponent(localPutMatch[1]);
        const exp = url.searchParams.get('exp');
        const sig = url.searchParams.get('sig');
        if (!storageService.verifyLocalSignature('PUT', objectKey, exp, sig)) {
          return sendJson(res, 403, { error: 'Invalid or expired presigned upload URL.' });
        }
        const buffer = await readRawBody(req);
        await storageService.putLocalObject(objectKey, buffer);
        return sendJson(res, 200, { uploaded: true, objectKey, sizeBytes: buffer.length });
      }

      const localGetMatch = pathname.match(/^\/storage\/object\/(.+)$/);
      if (method === 'GET' && localGetMatch && storageService.mode === 'local') {
        const objectKey = decodeURIComponent(localGetMatch[1]);
        const exp = url.searchParams.get('exp');
        const sig = url.searchParams.get('sig');
        if (!storageService.verifyLocalSignature('GET', objectKey, exp, sig)) {
          return sendJson(res, 403, { error: 'Invalid or expired download URL.' });
        }
        const buffer = await storageService.getLocalObject(objectKey);
        if (!buffer) {
          return sendJson(res, 404, { error: 'Object not found.' });
        }
        const isZip = objectKey.endsWith('.zip');
        res.writeHead(200, {
          'Content-Type': isZip ? 'application/zip' : 'application/octet-stream',
          'Content-Length': buffer.length,
          'Access-Control-Allow-Origin': '*',
        });
        res.end(buffer);
        return;
      }

      return sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const status = err.statusCode || 500;
      return sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  };
}
