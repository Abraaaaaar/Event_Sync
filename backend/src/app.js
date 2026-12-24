import { createHostAuth } from './services/hostAuth.js';
import crypto from 'node:crypto';
import { createAuthService } from './services/authService.js';
import { validateMediaUploadConstraints } from './services/eventWindow.js';
import {
  computeUploadPhase,
  enrichEventLifecycle,
  validateConfirmLifecycle,
  validatePresignLifecycle,
} from './services/eventLifecycle.js';
import { createStorageService, sanitizeFilename } from './services/storageService.js';
import { pipeline } from 'node:stream/promises';
import { createMediaCleanup } from './services/mediaCleanup.js';
import { exportOriginals } from './services/zipExporter.js';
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
      throw Object.assign(new Error('Request payload too large'), { statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400, code: 'INVALID_JSON' });
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

function sendError(res, statusCode, code, error) {
  return sendJson(res, statusCode, { code, error });
}

/**
 * Creates the EventSync HTTP request handler with injected config/repo/storage/auth.
 */
export function createApp({ config, repo, storage, auth, hostAuth = createHostAuth(config), nowFn = () => new Date() } = {}) {
  const repository = repo || createRepository(config);
  const storageService = storage || createStorageService(config);
  const removeCopies = createMediaCleanup(storageService);
  let readiness;
  let nextProbe = 0;
  const authService = auth || createAuthService(config.authSecret);

  async function requireAuth(req, expectedRole) {
    const token = authService.extractBearer(req.headers.authorization);
    if (!token) {
      throw Object.assign(new Error('Missing Bearer token'), { statusCode: 401, code: 'UNAUTHORIZED' });
    }
    let claims;
    try {
      claims = token.startsWith('hs_') ? await hostAuth.lookup(token, repository) : authService.verifyToken(token);
    } catch (err) {
      if (token.startsWith('hs_')) throw err;
      throw Object.assign(new Error(err.message), { statusCode: 401, code: 'UNAUTHORIZED' });
    }
    if (expectedRole && claims.role !== expectedRole) {
      throw Object.assign(new Error(`Requires ${expectedRole} role`), { statusCode: 403, code: 'ROLE_FORBIDDEN' });
    }
    return claims;
  }

  /**
   * Verifies a guest token against live DB membership & session_version.
   */
  async function requireActiveMember(claims, { allowArchived = false } = {}) {
    if (claims.role !== 'guest') {
      throw Object.assign(new Error('Guest token required.'), { statusCode: 403, code: 'ROLE_FORBIDDEN' });
    }
    if (claims.sv == null) {
      throw Object.assign(new Error('Session expired. Please update EventSync and rejoin.'), {
        statusCode: 401,
        code: 'SESSION_REVOKED',
      });
    }
    const member = await repository.getMemberById(claims.sub);
    if (!member || member.event_id !== claims.eventId) {
      throw Object.assign(new Error('Membership not found for this event.'), {
        statusCode: 403,
        code: 'MEMBERSHIP_REVOKED',
      });
    }
    if (member.status === 'banned') {
      throw Object.assign(new Error('You were removed from this event by the host.'), {
        statusCode: 403,
        code: 'MEMBER_BANNED',
      });
    }
    if (member.status !== 'active' || Number(member.session_version) !== Number(claims.sv)) {
      throw Object.assign(new Error("You're no longer in this event."), {
        statusCode: 401,
        code: 'SESSION_REVOKED',
      });
    }

    const event = await repository.getEventById(member.event_id);
    if (!event) {
      throw Object.assign(new Error('Event not found.'), { statusCode: 404, code: 'EVENT_NOT_FOUND' });
    }
    if (!allowArchived && event.status === 'archived') {
      throw Object.assign(new Error('This event has been archived.'), {
        statusCode: 410,
        code: 'EVENT_ARCHIVED',
      });
    }
    const album = await repository.getAlbumByMemberId(member.id);
    return { member, event, album };
  }

  async function requireHostEvent(req, eventId) {
    const claims = await requireAuth(req, 'host');
    const event = await repository.getEventById(eventId);
    if (!event) {
      throw Object.assign(new Error('Event not found.'), { statusCode: 404, code: 'EVENT_NOT_FOUND' });
    }
    if (event.host_id !== claims.sub) {
      throw Object.assign(new Error('Only the event host can manage this event.'), {
        statusCode: 403,
        code: 'FORBIDDEN',
      });
    }
    return { claims, event };
  }

  async function syncScheduledEndIfNeeded(event) {
    const now = nowFn();
    if (event && event.status === 'active' && now.getTime() > Date.parse(event.ends_at)) {
      const res = await repository.endEvent(event.id, { mode: 'flush', endedBy: 'schedule', now });
      return res?.event || event;
    }
    return event;
  }

  function signMediaUrls(assets, ttlSeconds) {
    return assets.map((asset) => ({
      ...asset,
      downloadUrl: storageService.presignDownload(asset.storage_key, ttlSeconds),
      thumbnailUrl: asset.thumbnail_key
        ? storageService.presignDownload(asset.thumbnail_key, ttlSeconds)
        : storageService.presignDownload(asset.storage_key, ttlSeconds),
    }));
  }

  return async function handleRequest(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const url = new URL(req.url, config.publicApiBaseUrl);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();
    const now = nowFn();
    const defaultFlush = config.defaultUploadFlushMinutes ?? 15;
    const guestTtl = config.guestDownloadUrlTtlSeconds ?? 300;
    const hostTtl = config.hostDownloadUrlTtlSeconds ?? 900;

    try {
      // 0. Health Check
      if (method === 'GET' && pathname === '/ready') {
        if (!readiness || Date.now() >= nextProbe) {
          nextProbe = Date.now() + 10000;
          const signal = AbortSignal.timeout(5000);
          readiness = Promise.all([
            repository.checkReady?.(signal, Boolean(config.googleWebClientId)),
            storageService.headObject('eventsync-ready.txt', signal),
          ]).then(([, marker]) => storageService.mode === 'local' || marker.exists).catch(() => false);
        }
        const ready = await readiness;
        return sendJson(res, ready ? 200 : 503, { status: ready ? 'ready' : 'unavailable' });
      }

      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          status: 'ok',
          databaseMode: config.databaseMode,
          storageMode: config.storageMode,
          timestamp: now.toISOString(),
        });
      }

      if (method === 'POST' && pathname === '/auth/host/logout') {
        await hostAuth.revoke(authService.extractBearer(req.headers.authorization), repository);
        return sendJson(res, 200, { signedOut: true });
      }
      if (method === 'POST' && pathname === '/auth/host/refresh') {
        res.setHeader('Cache-Control', 'no-store');
        const token = authService.extractBearer(req.headers.authorization);
        return sendJson(res, 200, await hostAuth.renew(token, repository));
      }
      if (method === 'POST' && pathname === '/auth/host/google') {
        const identity = await hostAuth.exchange(await readJsonBody(req, 16384));
        const host = await repository.upsertHost(identity);
        if (host.id !== identity.id) {
          return sendError(res, 409, 'HOST_LINK_REQUIRED', 'Existing host account requires ownership review.');
        }
        res.setHeader('Cache-Control', 'no-store');
        return sendJson(res, 200, await hostAuth.issue(host, repository));
      }

      // 2. POST /events — Host creates event with explicit allowGuestViewMainGallery
      if (method === 'POST' && pathname === '/events') {
        const claims = await requireAuth(req, 'host');
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        if (title.length < 2 || title.length > 120) {
          return sendError(res, 400, 'INVALID_TITLE', 'Event title must be between 2 and 120 characters.');
        }

        const allowViewRaw =
          body.allowGuestViewMainGallery !== undefined
            ? body.allowGuestViewMainGallery
            : body.allow_guest_view_main_gallery;
        if (typeof allowViewRaw !== 'boolean') {
          return sendError(
            res,
            400,
            'VISIBILITY_SETTING_REQUIRED',
            'allowGuestViewMainGallery (boolean) is required when creating an event.'
          );
        }

        const startsAt = body.startsAt || body.starts_at;
        const endsAt = body.endsAt || body.ends_at;
        const startsMs = Date.parse(startsAt);
        const endsMs = Date.parse(endsAt);
        if (Number.isNaN(startsMs) || Number.isNaN(endsMs) || endsMs <= startsMs) {
          return sendError(
            res,
            400,
            'INVALID_EVENT_WINDOW',
            'Valid startsAt and endsAt timestamps are required (endsAt > startsAt).'
          );
        }

        const flushMins =
          body.uploadFlushMinutes != null
            ? Number(body.uploadFlushMinutes)
            : body.upload_flush_minutes != null
            ? Number(body.upload_flush_minutes)
            : defaultFlush;
        if (!Number.isFinite(flushMins) || flushMins < 0 || flushMins > 60) {
          return sendError(res, 400, 'INVALID_FLUSH_MINUTES', 'uploadFlushMinutes must be between 0 and 60.');
        }

        const retentionDays = Number(body.retentionDays || config.eventRetentionDays);
        const expiresAt = new Date(endsMs + retentionDays * 86400 * 1000).toISOString();
        const maxStorageBytes = Number(body.maxStorageBytes || config.defaultEventQuotaBytes);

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
          allow_guest_view_main_gallery: allowViewRaw,
          allow_guest_withdraw_on_leave: Boolean(
            body.allowGuestWithdrawOnLeave ?? body.allow_guest_withdraw_on_leave ?? false
          ),
          upload_flush_minutes: flushMins,
          confirm_grace_seconds: config.presignExpiresSeconds || 300,
        });

        const enriched = enrichEventLifecycle(event, now, config);
        return sendJson(res, 201, {
          event: enriched,
          uploadPhase: enriched.upload_phase,
          inviteCode: event.invite_code,
          qrPayload: `eventsync://join/${event.invite_code}`,
          webFallbackUrl: `${config.publicApiBaseUrl}/join/${event.invite_code}`,
        });
      }

      // 3. POST /events/:code/join — Idempotent per (event, deviceInstallId), auto-provisions guest album
      const joinMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/join$/);
      if (method === 'POST' && joinMatch) {
        const code = joinMatch[1];
        let event = await repository.getEventByInviteCode(code);
        if (!event) {
          return sendError(res, 404, 'EVENT_NOT_FOUND', 'Invalid invite code. Event not found.');
        }
        event = await syncScheduledEndIfNeeded(event);
        const phase = computeUploadPhase(event, now, defaultFlush);
        if (event.status === 'archived') {
          return sendError(res, 410, 'EVENT_ARCHIVED', 'This event has been archived.');
        }
        if (phase !== 'open' && phase !== 'not_started') {
          return sendError(res, 403, 'EVENT_ENDED', 'This event has ended and is no longer accepting guests.');
        }

        const body = await readJsonBody(req);
        const displayName = String(body.displayName || 'Guest').trim().slice(0, 60) || 'Guest';
        const deviceInstallId = String(body.deviceInstallId || body.deviceFingerprint || '').trim();
        if (!deviceInstallId) {
          return sendError(res, 400, 'DEVICE_INSTALL_ID_REQUIRED', 'deviceInstallId is required to join an event.');
        }

        const { member, album, rejoined } = await repository.joinEvent({
          eventId: event.id,
          displayName,
          deviceInstallId,
          now,
        });

        const token = authService.signGuestToken(member, event, album);
        const enrichedEvent = enrichEventLifecycle(event, now, config);
        return sendJson(res, 200, {
          token,
          member: {
            id: member.id,
            event_id: member.event_id,
            display_name: member.display_name,
            status: member.status,
            uploads_muted: Boolean(member.uploads_muted),
            avatar_color: member.avatar_color,
            rejoined,
          },
          // Keep legacy alias for smooth transition
          participant: {
            id: member.id,
            event_id: member.event_id,
            display_name: member.display_name,
          },
          guestAlbum: album
            ? {
                id: album.id,
                display_label: album.display_label,
                media_count: album.media_count,
                total_bytes: album.total_bytes,
              }
            : null,
          event: enrichedEvent,
        });
      }

      // 4. GET /me — Guest session, album stats, and live event lifecycle & visibility state
      if (method === 'GET' && pathname === '/me') {
        const claims = await requireAuth(req, 'guest');
        let { member, event, album } = await requireActiveMember(claims);
        event = await syncScheduledEndIfNeeded(event);
        const enrichedEvent = enrichEventLifecycle(event, now, config);
        return sendJson(res, 200, {
          member: {
            id: member.id,
            event_id: member.event_id,
            display_name: member.display_name,
            status: member.status,
            uploads_muted: Boolean(member.uploads_muted),
            capture_floor_at: member.capture_floor_at,
          },
          guestAlbum: album
            ? {
                id: album.id,
                display_label: album.display_label,
                media_count: album.media_count,
                total_bytes: album.total_bytes,
                last_upload_at: album.last_upload_at,
              }
            : null,
          event: enrichedEvent,
        });
      }

      // 5. POST /me/heartbeat — Guest reports pending queue count & gets latest phase/visibility
      if (method === 'POST' && pathname === '/me/heartbeat') {
        const claims = await requireAuth(req, 'guest');
        let { member, event } = await requireActiveMember(claims);
        event = await syncScheduledEndIfNeeded(event);
        const body = await readJsonBody(req);
        await repository.updateMemberHeartbeat(member.id, {
          pendingQueueCount: Number(body.pendingQueueCount || 0),
        });
        const enrichedEvent = enrichEventLifecycle(event, now, config);
        return sendJson(res, 200, {
          uploadPhase: enrichedEvent.upload_phase,
          effectiveEnd: enrichedEvent.effective_end,
          uploadFlushDeadline: enrichedEvent.upload_flush_deadline,
          allowGuestViewMainGallery: Boolean(event.allow_guest_view_main_gallery),
          allowGuestWithdrawOnLeave: Boolean(event.allow_guest_withdraw_on_leave),
          uploadsMuted: Boolean(member.uploads_muted),
        });
      }

      // 6. GET /me/album — Guest's own album (always accessible while active, regardless of gallery flag)
      if (method === 'GET' && pathname === '/me/album') {
        const claims = await requireAuth(req, 'guest');
        const { event, album } = await requireActiveMember(claims);
        const media = album ? await repository.listAlbumMedia(event.id, album.id, { approvedOnly: false }) : [];
        return sendJson(res, 200, {
          guestAlbum: album,
          count: media.length,
          media: signMediaUrls(media, guestTtl),
        });
      }

      // 7. POST /events/:id/leave — Guest self-removal (idempotent even with stale token if already left)
      const leaveMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/leave$/);
      if (method === 'POST' && leaveMatch) {
        const eventId = leaveMatch[1];
        const claims = await requireAuth(req, 'guest');
        if (claims.eventId !== eventId) {
          return sendError(res, 403, 'MEMBERSHIP_REVOKED', 'Token does not belong to this event.');
        }
        const member = await repository.getMemberById(claims.sub);
        if (!member || member.event_id !== eventId) {
          return sendError(res, 403, 'MEMBERSHIP_REVOKED', 'Membership not found.');
        }
        if (member.status === 'left') {
          return sendJson(res, 200, {
            memberStatus: 'left',
            alreadyLeft: true,
            cancelledAssetCount: 0,
            withdrawnAssetCount: 0,
            retainedAssetCount: 0,
          });
        }
        if (member.status === 'banned') {
          return sendJson(res, 200, {
            memberStatus: 'banned',
            alreadyLeft: true,
            cancelledAssetCount: 0,
            withdrawnAssetCount: 0,
            retainedAssetCount: 0,
          });
        }
        if (Number(member.session_version) !== Number(claims.sv)) {
          return sendError(res, 401, 'SESSION_REVOKED', 'Session already revoked.');
        }

        let event = await repository.getEventById(eventId);
        if (!event) return sendError(res, 404, 'EVENT_NOT_FOUND', 'Event not found.');
        event = await syncScheduledEndIfNeeded(event);
        const phase = computeUploadPhase(event, now, defaultFlush);

        const body = await readJsonBody(req);
        const uploadRetention = body.uploadRetention === 'withdraw' ? 'withdraw' : 'keep';
        if (uploadRetention === 'withdraw') {
          if (!event.allow_guest_withdraw_on_leave || (phase !== 'open' && phase !== 'flush')) {
            return sendError(
              res,
              403,
              'WITHDRAW_NOT_ALLOWED',
              'Removing uploaded photos when leaving is not allowed for this event.'
            );
          }
        }

        const result = await repository.leaveEvent({
          eventId,
          memberId: member.id,
          uploadRetention,
          sessionVersion: claims.sv,
          now,
        });
        const cleanupFailedCount = await removeCopies(result.withdrawnStorageKeys);
        return sendJson(res, 200, {
          cleanupFailedCount,
          memberStatus: 'left',
          alreadyLeft: result.alreadyLeft,
          cancelledAssetCount: result.cancelledAssetCount,
          withdrawnAssetCount: result.withdrawnAssetCount,
          retainedAssetCount: result.retainedAssetCount,
        });
      }

      // 8. POST /media/presign — Validates active member, mute, lifecycle phase, quota, dedupe & album isolation
      if (method === 'POST' && pathname === '/media/presign') {
        const claims = await requireAuth(req, 'guest');
        let { member, event, album } = await requireActiveMember(claims);
        if (member.uploads_muted) {
          return sendError(res, 403, 'MEMBER_UPLOAD_MUTED', 'Uploads are currently paused by the event host.');
        }
        event = await syncScheduledEndIfNeeded(event);
        const body = await readJsonBody(req);

        const lifecycleCheck = validatePresignLifecycle({
          event,
          member,
          capturedAt: body.capturedAt || body.captured_at,
          now,
          clockSkewToleranceSeconds: config.clockSkewToleranceSeconds ?? 120,
          defaultFlushMinutes: defaultFlush,
        });
        if (!lifecycleCheck.valid) {
          return sendError(res, lifecycleCheck.statusCode, lifecycleCheck.code, lifecycleCheck.message);
        }

        const mimeType = body.mimeType || body.mime_type;
        const sizeBytes = body.sizeBytes || body.size_bytes;
        const sha256Hash = String(body.sha256Hash || body.sha256_hash || '').trim().toLowerCase();
        const filename = body.filename || body.original_filename || 'capture.jpg';

        if (!sha256Hash || sha256Hash.length < 16) {
          return sendError(res, 400, 'INVALID_HASH', 'A valid sha256Hash is required for deduplication.');
        }

        const existing = await repository.findMediaByHash(event.id, sha256Hash);
        if (existing && existing.upload_status === 'completed') {
          return sendJson(res, 200, {
            duplicate: true,
            mediaId: existing.id,
            guestAlbumId: existing.guest_album_id,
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
          return sendError(
            res,
            constraintCheck.code === 'EVENT_QUOTA_EXCEEDED' ? 413 : 400,
            constraintCheck.code,
            constraintCheck.message
          );
        }

        const reuseExisting = existing && existing.member_id === member.id && existing.upload_status === 'presigned';
        const mediaId = reuseExisting ? existing.id : crypto.randomUUID();
        const storageKey = reuseExisting
          ? existing.storage_key
          : storageService.buildMediaKey(event.id, mediaId, filename);

        if (!reuseExisting) {
          await repository.createMediaAsset({
            id: mediaId,
            event_id: event.id,
            member_id: member.id,
            guest_album_id: album.id, // Server-derived, never client-supplied
            storage_key: storageKey,
            original_filename: filename,
            mime_type: String(mimeType).toLowerCase(),
            size_bytes: Number(sizeBytes),
            sha256_hash: sha256Hash,
            captured_at: new Date(Date.parse(body.capturedAt || body.captured_at)).toISOString(),
            presigned_at: now.toISOString(),
          });
        }

        const uploadUrl = storageService.presignUpload(storageKey, config.presignExpiresSeconds);
        return sendJson(res, 200, {
          duplicate: false,
          mediaId,
          guestAlbumId: album.id,
          storageKey,
          uploadUrl,
          method: 'PUT',
          expiresInSeconds: config.presignExpiresSeconds,
          headers: {
            'Content-Type': String(mimeType).toLowerCase(),
          },
        });
      }

      // 9. POST /media/confirm — Marks upload complete, enforces confirm window & R2 HEAD check
      if (method === 'POST' && pathname === '/media/confirm') {
        const claims = await requireAuth(req, 'guest');
        let { member, event } = await requireActiveMember(claims);
        event = await syncScheduledEndIfNeeded(event);
        const body = await readJsonBody(req);
        const mediaId = body.mediaId || body.media_id;
        if (!mediaId) {
          return sendError(res, 400, 'MEDIA_ID_REQUIRED', 'mediaId is required.');
        }

        const asset = await repository.getMediaAssetById(mediaId);
        if (!asset || asset.event_id !== event.id) {
          return sendError(res, 404, 'MEDIA_NOT_FOUND', 'Media asset not found.');
        }
        if (asset.member_id !== member.id) {
          return sendError(res, 403, 'FORBIDDEN', 'You can only confirm your own uploads.');
        }
        if (['deleted', 'withdrawn'].includes(asset.moderation_status) || ['cancelled', 'deleted'].includes(asset.upload_status)) {
          return sendError(res, 409, 'INVALID_STATE_TRANSITION', 'This upload is no longer active.');
        }
        if (asset.upload_status === 'completed') {
          return sendJson(res, 200, {
            asset,
            downloadUrl: storageService.presignDownload(asset.storage_key, guestTtl),
          });
        }

        const confirmCheck = validateConfirmLifecycle({
          event,
          asset,
          now,
          defaultConfirmGraceSeconds: config.presignExpiresSeconds ?? 300,
          defaultFlushMinutes: defaultFlush,
        });
        if (!confirmCheck.valid) {
          await repository.cancelMediaAsset(mediaId, 'event_ended');
          return sendError(res, confirmCheck.statusCode, confirmCheck.code, confirmCheck.message);
        }

        const head = await storageService.headObject(asset.storage_key);
        if (!head.exists || head.sizeBytes !== Number(asset.size_bytes)) {
          return sendError(res, 409, 'OBJECT_MISSING', 'The original is missing or incomplete. Retry the upload.');
        }

        // A host may mute or revoke membership while the original is in transit.
        const latest = await requireActiveMember(claims);
        if (latest.member.uploads_muted) {
          return sendError(res, 403, 'MEMBER_UPLOAD_MUTED', 'Uploads are currently paused by the event host.');
        }
        const confirmed = await repository.confirmMediaAsset(mediaId, {
          width: body.width,
          height: body.height,
          durationMs: body.durationMs,
          thumbnailKey: body.thumbnailKey,
        });

        return sendJson(res, 200, {
          asset: confirmed,
          downloadUrl: storageService.presignDownload(confirmed.storage_key, guestTtl),
        });
      }

      // 10. Host Event Lifecycle: GET /events/:id/end-preview, POST /events/:id/end, POST /events/:id/archive
      const endPreviewMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/end-preview$/);
      if (method === 'GET' && endPreviewMatch) {
        const { event } = await requireHostEvent(req, endPreviewMatch[1]);
        const preview = await repository.getEndPreview(event.id);
        return sendJson(res, 200, preview);
      }

      const endMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/end$/);
      if (method === 'POST' && endMatch) {
        const { event } = await requireHostEvent(req, endMatch[1]);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events cannot be ended again.');
        }
        const body = await readJsonBody(req);
        const mode = body.mode === 'hard' ? 'hard' : 'flush';
        const result = await repository.endEvent(event.id, { mode, endedBy: 'host', now });
        const enriched = enrichEventLifecycle(result.event, now, config);
        return sendJson(res, 200, {
          event: enriched,
          uploadPhase: enriched.upload_phase,
          alreadyEnded: result.alreadyEnded,
        });
      }

      const archiveMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/archive$/);
      if (method === 'POST' && archiveMatch) {
        let { event } = await requireHostEvent(req, archiveMatch[1]);
        event = await syncScheduledEndIfNeeded(event);
        if (event.status === 'archived') {
          return sendJson(res, 200, { event: enrichEventLifecycle(event, now, config), alreadyArchived: true });
        }
        if (event.status !== 'ended') {
          return sendError(res, 409, 'INVALID_STATE_TRANSITION', 'End the event before archiving it.');
        }
        const phase = computeUploadPhase(event, now, defaultFlush);
        if (phase === 'flush') {
          return sendError(
            res,
            409,
            'FLUSH_IN_PROGRESS',
            'Cannot archive while the post-event upload grace period is still active.'
          );
        }
        const result = await repository.archiveEvent(event.id, { now });
        return sendJson(res, 200, {
          event: enrichEventLifecycle(result.event, now, config),
          alreadyArchived: result.alreadyArchived,
        });
      }

      // 11. PATCH /events/:id/settings & POST /events/:id/invite/rotate
      const settingsMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/settings$/);
      if (method === 'PATCH' && settingsMatch) {
        let { event } = await requireHostEvent(req, settingsMatch[1]);
        event = await syncScheduledEndIfNeeded(event);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events are read-only.');
        }
        const body = await readJsonBody(req);
        const patch = {};
        if (typeof body.allowGuestViewMainGallery === 'boolean') {
          patch.allow_guest_view_main_gallery = body.allowGuestViewMainGallery;
        }
        if (typeof body.allowGuestWithdrawOnLeave === 'boolean') {
          patch.allow_guest_withdraw_on_leave = body.allowGuestWithdrawOnLeave;
        }
        if (typeof body.joinsLocked === 'boolean') {
          if (event.status !== 'active') {
            return sendError(res, 409, 'EVENT_ENDED', 'Cannot change join lock after the event has ended.');
          }
          patch.joins_locked = body.joinsLocked;
        }
        if (body.uploadFlushMinutes != null) {
          if (event.status !== 'active') {
            return sendError(res, 409, 'EVENT_ENDED', 'Cannot change upload grace period after the event has ended.');
          }
          const mins = Number(body.uploadFlushMinutes);
          if (!Number.isFinite(mins) || mins < 0 || mins > 60) {
            return sendError(res, 400, 'INVALID_FLUSH_MINUTES', 'uploadFlushMinutes must be between 0 and 60.');
          }
          patch.upload_flush_minutes = mins;
        }
        const updated = await repository.updateEventSettings(event.id, patch);
        return sendJson(res, 200, { event: enrichEventLifecycle(updated, now, config) });
      }

      const rotateInviteMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/invite\/rotate$/);
      if (method === 'POST' && rotateInviteMatch) {
        let { event } = await requireHostEvent(req, rotateInviteMatch[1]);
        event = await syncScheduledEndIfNeeded(event);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events cannot rotate invite codes.');
        }
        if (event.status !== 'active') {
          return sendError(res, 409, 'EVENT_ENDED', 'Cannot rotate invite code after the event has ended.');
        }
        let inviteCode = generateInviteCode(6);
        while (await repository.getEventByInviteCode(inviteCode)) {
          inviteCode = generateInviteCode(6);
        }
        const updated = await repository.updateEventSettings(event.id, { invite_code: inviteCode });
        return sendJson(res, 200, {
          event: enrichEventLifecycle(updated, now, config),
          inviteCode,
          qrPayload: `eventsync://join/${inviteCode}`,
          webFallbackUrl: `${config.publicApiBaseUrl}/join/${inviteCode}`,
        });
      }

      // 12. Event Manager — Members list & moderation (ban / unban / remove / mute)
      const membersListMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/members$/);
      if (method === 'GET' && membersListMatch) {
        const { event } = await requireHostEvent(req, membersListMatch[1]);
        const statusParam = url.searchParams.get('status') || 'all';
        const members = await repository.listEventMembers(event.id, { status: statusParam });
        return sendJson(res, 200, { event: enrichEventLifecycle(event, now, config), count: members.length, members });
      }

      const memberActionMatch = pathname.match(
        /^\/events\/([A-Za-z0-9_-]+)\/members\/([A-Za-z0-9_-]+)\/(ban|unban|remove|mute)$/
      );
      if ((method === 'POST' || method === 'PATCH') && memberActionMatch) {
        const [, eventId, memberId, action] = memberActionMatch;
        const { claims, event } = await requireHostEvent(req, eventId);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events are read-only.');
        }
        const body = await readJsonBody(req);
        const mediaAction = ['keep', 'hide', 'delete'].includes(body.mediaAction) ? body.mediaAction : 'keep';
        const result = await repository.moderateMember({
          eventId: event.id,
          memberId,
          action,
          hostId: claims.sub,
          mediaAction,
          reason: body.reason || null,
          uploadsMuted: Boolean(body.uploadsMuted),
          now,
        });
        if (!result) {
          return sendError(res, 404, 'MEMBER_NOT_FOUND', 'Member not found in this event.');
        }
        const cleanupFailedCount = await removeCopies(result.deletedStorageKeys);
        return sendJson(res, 200, {
          cleanupFailedCount,
          member: {
            id: result.member.id,
            display_name: result.member.display_name,
            status: result.member.status,
            uploads_muted: Boolean(result.member.uploads_muted),
            banned_at: result.member.banned_at,
            ban_reason: result.member.ban_reason,
          },
          deletedMediaCount: (result.deletedStorageKeys || []).length,
        });
      }

      // 13. Main Gallery (Albums directory, Album media, Highlights) — Host OR Active Guest when flag=true
      const albumsMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/albums$/);
      if (method === 'GET' && albumsMatch) {
        const eventId = albumsMatch[1];
        const claims = await requireAuth(req);
        let event;
        let isHost = false;
        let viewerMemberId = null;

        if (claims.role === 'host') {
          const resHost = await requireHostEvent(req, eventId);
          event = await syncScheduledEndIfNeeded(resHost.event);
          isHost = true;
        } else {
          const resGuest = await requireActiveMember(claims);
          if (resGuest.event.id !== eventId) {
            return sendError(res, 403, 'MEMBERSHIP_REVOKED', 'Token does not match event.');
          }
          event = await syncScheduledEndIfNeeded(resGuest.event);
          if (!event.allow_guest_view_main_gallery) {
            return sendError(
              res,
              403,
              'GALLERY_RESTRICTED',
              'The host has restricted the Event Gallery to private mode.'
            );
          }
          viewerMemberId = resGuest.member.id;
        }

        const albums = await repository.listEventAlbums(event.id, {
          forRole: isHost ? 'host' : 'guest',
          viewerMemberId,
        });
        const ttl = isHost ? hostTtl : guestTtl;
        const signed = albums.map(({ cover_storage_key, ...rest }) => ({
          ...rest,
          cover_thumbnail_url: cover_storage_key ? storageService.presignDownload(cover_storage_key, ttl) : null,
        }));

        return sendJson(res, 200, {
          event: enrichEventLifecycle(event, now, config),
          count: signed.length,
          albums: signed,
        });
      }

      const albumMediaMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/albums\/([A-Za-z0-9_-]+)\/media$/);
      if (method === 'GET' && albumMediaMatch) {
        const [, eventId, albumId] = albumMediaMatch;
        const claims = await requireAuth(req);
        let event;
        let isHost = false;

        if (claims.role === 'host') {
          const resHost = await requireHostEvent(req, eventId);
          event = resHost.event;
          isHost = true;
        } else {
          const resGuest = await requireActiveMember(claims);
          if (resGuest.event.id !== eventId) {
            return sendError(res, 403, 'MEMBERSHIP_REVOKED', 'Token does not match event.');
          }
          event = resGuest.event;
          const isOwnAlbum = resGuest.album?.id === albumId;
          if (!isOwnAlbum && !event.allow_guest_view_main_gallery) {
            return sendError(
              res,
              403,
              'GALLERY_RESTRICTED',
              'The host has restricted the Event Gallery to private mode.'
            );
          }
        }

        const album = await repository.getAlbumById(albumId);
        if (!album || album.event_id !== event.id) {
          return sendError(res, 404, 'ALBUM_NOT_FOUND', 'Guest album not found.');
        }

        const media = await repository.listAlbumMedia(event.id, album.id, { approvedOnly: !isHost });
        return sendJson(res, 200, {
          album,
          count: media.length,
          media: signMediaUrls(media, isHost ? hostTtl : guestTtl),
        });
      }

      const highlightsMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/highlights$/);
      if (method === 'GET' && highlightsMatch) {
        const eventId = highlightsMatch[1];
        const claims = await requireAuth(req);
        let event;
        let isHost = false;

        if (claims.role === 'host') {
          const resHost = await requireHostEvent(req, eventId);
          event = resHost.event;
          isHost = true;
        } else {
          const resGuest = await requireActiveMember(claims);
          if (resGuest.event.id !== eventId) {
            return sendError(res, 403, 'MEMBERSHIP_REVOKED', 'Token does not match event.');
          }
          event = resGuest.event;
          if (!event.allow_guest_view_main_gallery) {
            return sendError(
              res,
              403,
              'GALLERY_RESTRICTED',
              'The host has restricted the Event Gallery to private mode.'
            );
          }
        }

        const media = await repository.listFeaturedMedia(event.id);
        return sendJson(res, 200, {
          event: enrichEventLifecycle(event, now, config),
          count: media.length,
          media: signMediaUrls(media, isHost ? hostTtl : guestTtl),
        });
      }

      // 14. Host Media Curation & Moderation (feature / hide / delete)
      const featureMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/media\/([A-Za-z0-9_-]+)\/feature$/);
      if ((method === 'PUT' || method === 'DELETE') && featureMatch) {
        const [, eventId, mediaId] = featureMatch;
        const { claims, event } = await requireHostEvent(req, eventId);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events are read-only.');
        }
        const updated = await repository.setMediaFeatured(event.id, mediaId, method === 'PUT', claims.sub);
        if (!updated) return sendError(res, 404, 'MEDIA_NOT_FOUND', 'Media asset not found.');
        return sendJson(res, 200, { asset: updated, featured: Boolean(updated.featured_at) });
      }

      const moderationMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/media\/([A-Za-z0-9_-]+)\/moderation$/);
      if (method === 'PATCH' && moderationMatch) {
        const [, eventId, mediaId] = moderationMatch;
        const { event } = await requireHostEvent(req, eventId);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events are read-only.');
        }
        const body = await readJsonBody(req);
        if (!['approved', 'hidden'].includes(body.moderationStatus)) {
          return sendError(res, 400, 'INVALID_MODERATION_STATUS', 'moderationStatus must be "approved" or "hidden".');
        }
        const updated = await repository.setMediaModeration(event.id, mediaId, body.moderationStatus);
        if (!updated) return sendError(res, 404, 'MEDIA_NOT_FOUND', 'Media asset not found.');
        return sendJson(res, 200, { asset: updated });
      }

      // Legacy GET /events/:id/media (host-only, kept for backward compatibility)
      const mediaListMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/media$/);
      if (method === 'GET' && mediaListMatch) {
        const { event } = await requireHostEvent(req, mediaListMatch[1]);
        const assets = await repository.listEventMedia(event.id, { includeHidden: true });
        return sendJson(res, 200, {
          event: enrichEventLifecycle(event, now, config),
          count: assets.length,
          media: signMediaUrls(assets, hostTtl),
        });
      }

      // DELETE /events/:id/media/:mediaId — Host deletes media (local + R2)
      const mediaDeleteMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/media\/([A-Za-z0-9_-]+)$/);
      if (method === 'DELETE' && mediaDeleteMatch) {
        const [, eventId, mediaId] = mediaDeleteMatch;
        const { event } = await requireHostEvent(req, eventId);
        if (event.status === 'archived') {
          return sendError(res, 409, 'EVENT_ARCHIVED', 'Archived events are read-only.');
        }
        const deleted = await repository.deleteMediaAsset(event.id, mediaId);
        if (!deleted) return sendError(res, 404, 'MEDIA_NOT_FOUND', 'Media asset not found.');
        const cleanupFailedCount = await removeCopies([deleted.storage_key]);
        return sendJson(res, 200, { deleted: true, mediaId: deleted.id, cleanupFailedCount });
      }

      // 15. POST /events/:id/export — Per-album foldered ZIP export (scope: all | highlights | album)
      const exportMatch = pathname.match(/^\/events\/([A-Za-z0-9_-]+)\/export$/);
      if (method === 'POST' && exportMatch) {
        const { event } = await requireHostEvent(req, exportMatch[1]);
        const body = await readJsonBody(req);
        const scope = ['all', 'highlights', 'album'].includes(body.scope) ? body.scope : 'all';

        let assets = [];
        if (scope === 'highlights') {
          assets = await repository.listFeaturedMedia(event.id);
        } else if (scope === 'album' && body.albumId) {
          assets = await repository.listAlbumMedia(event.id, body.albumId, { approvedOnly: true });
        } else {
          assets = await repository.listEventMedia(event.id, { approvedOnly: true });
        }

        if (assets.length === 0) {
          return sendError(res, 400, 'NO_MEDIA_TO_EXPORT', 'No approved media available to export.');
        }

        const exportKey = storageService.buildExportKey(event.id, crypto.randomUUID());
        const zipSizeBytes = await exportOriginals(storageService, assets, exportKey);
        const downloadUrl = storageService.presignDownload(exportKey, 3600);
        await repository.updateEventSettings(event.id, { last_exported_at: nowFn().toISOString() });
        return sendJson(res, 200, {
          status: 'ready', scope, fileCount: assets.length, zipSizeBytes, exportKey, downloadUrl,
        });
      }

      // 16. Local Storage Signed Direct Upload & Download Endpoints
      const localPutMatch = pathname.match(/^\/storage\/upload\/(.+)$/);
      if (method === 'PUT' && localPutMatch && storageService.mode === 'local') {
        const objectKey = decodeURIComponent(localPutMatch[1]);
        const exp = url.searchParams.get('exp');
        const sig = url.searchParams.get('sig');
        if (!storageService.verifyLocalSignature('PUT', objectKey, exp, sig)) {
          return sendError(res, 403, 'INVALID_SIGNATURE', 'Invalid or expired presigned upload URL.');
        }
        const sizeBytes = await storageService.writeLocalStream(objectKey, req, 550 * 1024 * 1024);
        return sendJson(res, 200, { uploaded: true, objectKey, sizeBytes });
      }

      const localGetMatch = pathname.match(/^\/storage\/object\/(.+)$/);
      if (method === 'GET' && localGetMatch && storageService.mode === 'local') {
        const objectKey = decodeURIComponent(localGetMatch[1]);
        const exp = url.searchParams.get('exp');
        const sig = url.searchParams.get('sig');
        if (!storageService.verifyLocalSignature('GET', objectKey, exp, sig)) {
          return sendError(res, 403, 'INVALID_SIGNATURE', 'Invalid or expired download URL.');
        }
        const meta = await storageService.headObject(objectKey);
        if (!meta.exists) {
          return sendError(res, 404, 'OBJECT_NOT_FOUND', 'Object not found.');
        }
        const isZip = objectKey.endsWith('.zip');
        res.writeHead(200, {
          'Content-Type': isZip ? 'application/zip' : 'application/octet-stream',
          'Content-Length': meta.sizeBytes,
          'Access-Control-Allow-Origin': '*',
        });
        await pipeline(await storageService.openOriginal(objectKey), res);
        return;
      }

      return sendError(res, 404, 'NOT_FOUND', `Route not found: ${method} ${pathname}`);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      const status = err.statusCode || 500;
      if (status >= 500) return sendError(res, status, status === 503 ? 'DATABASE_UNAVAILABLE' : 'INTERNAL_ERROR', 'Service unavailable. Try again later.');
      const code = err.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
      return sendError(res, status, code, err.message || 'Internal Server Error');
    }
  };
}
