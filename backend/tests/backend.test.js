import { createHostAuth } from '../src/services/hostAuth.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { validateEventWindow, validateMediaUploadConstraints } from '../src/services/eventWindow.js';
import { generateS3PresignedUrl } from '../src/services/storageService.js';

describe('Event Window & Quota Validation', () => {
  const event = {
    id: 'evt-1',
    starts_at: '2026-12-19T14:00:00.000Z',
    ends_at: '2026-12-19T18:00:00.000Z',
    expires_at: '2027-01-18T18:00:00.000Z',
    status: 'active',
    used_storage_bytes: 900,
    max_storage_bytes: 1000,
  };
  const now = new Date('2026-12-19T15:00:00.000Z');
  const config = getConfig();

  it('allows media captured inside the active event window', () => {
    const res = validateEventWindow({ event, capturedAt: '2026-12-19T15:30:00.000Z', now });
    assert.equal(res.valid, true);
  });

  it('rejects personal media captured before the event started', () => {
    const res = validateEventWindow({ event, capturedAt: '2026-12-19T13:59:59.000Z', now });
    assert.equal(res.valid, false);
    assert.equal(res.code, 'BEFORE_EVENT_WINDOW');
  });

  it('allows media within the post-event clock-skew grace window and rejects beyond it', () => {
    const withinGrace = validateEventWindow({
      event,
      capturedAt: '2026-12-19T18:10:00.000Z',
      now,
      graceMinutes: 15,
    });
    assert.equal(withinGrace.valid, true);

    const beyondGrace = validateEventWindow({
      event,
      capturedAt: '2026-12-19T18:20:00.000Z',
      now,
      graceMinutes: 15,
    });
    assert.equal(beyondGrace.valid, false);
    assert.equal(beyondGrace.code, 'AFTER_EVENT_WINDOW');
  });

  it('enforces allowed MIME types and per-event storage quota', () => {
    const badMime = validateMediaUploadConstraints({
      event,
      mimeType: 'application/x-executable',
      sizeBytes: 50,
      config,
    });
    assert.equal(badMime.valid, false);
    assert.equal(badMime.code, 'UNSUPPORTED_MEDIA_TYPE');

    const overQuota = validateMediaUploadConstraints({
      event,
      mimeType: 'image/jpeg',
      sizeBytes: 200,
      config,
    });
    assert.equal(overQuota.valid, false);
    assert.equal(overQuota.code, 'EVENT_QUOTA_EXCEEDED');
  });
});

describe('Cloudflare R2 AWS SigV4 Presigned URL Generator', () => {
  it('generates a properly formatted SigV4 presigned PUT URL', () => {
    const urlStr = generateS3PresignedUrl({
      method: 'PUT',
      endpointHost: 'acct123.r2.cloudflarestorage.com',
      bucketName: 'eventsync-media',
      objectKey: 'events/evt-1/originals/media-1_photo.jpg',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'super-secret-key',
      region: 'auto',
      expiresSeconds: 300,
      now: new Date('2026-12-19T14:00:00.000Z'),
    });

    const parsed = new URL(urlStr);
    assert.equal(parsed.protocol, 'https:');
    assert.equal(parsed.host, 'acct123.r2.cloudflarestorage.com');
    assert.equal(parsed.pathname, '/eventsync-media/events/evt-1/originals/media-1_photo.jpg');
    assert.equal(parsed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
    assert.equal(parsed.searchParams.get('X-Amz-Credential'), 'AKIAEXAMPLE/20261219/auto/s3/aws4_request');
    assert.equal(parsed.searchParams.get('X-Amz-Date'), '20261219T140000Z');
    assert.equal(parsed.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(parsed.searchParams.get('X-Amz-SignedHeaders'), 'host');
    assert.match(parsed.searchParams.get('X-Amz-Signature') || '', /^[0-9a-f]{64}$/);
  });
});

describe('End-to-End Backend API: Lifecycle, Privacy, Albums & Event Manager', () => {
  let server;
  let baseUrl;
  let tmpDir;
  let fakeNowMs;

  async function api(pathStr, { method = 'GET', token, body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${pathStr}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  async function uploadPhoto(guestToken, label, capturedAtIso, beforeConfirm) {
    const bytes = Buffer.from(`FAKE_JPEG_${label}_${Math.random()}`);
    const sha256Hash = crypto.createHash('sha256').update(bytes).digest('hex');
    const pre = await api('/media/presign', {
      method: 'POST',
      token: guestToken,
      body: {
        filename: `${label}.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: bytes.length,
        sha256Hash,
        capturedAt: capturedAtIso || new Date(fakeNowMs).toISOString(),
      },
    });
    if (pre.status !== 200 || pre.json.duplicate) return { pre };
    const putRes = await fetch(pre.json.uploadUrl, {
      method: 'PUT',
      headers: pre.json.headers,
      body: bytes,
    });
    assert.equal(putRes.status, 200);
    await beforeConfirm?.();
    const conf = await api('/media/confirm', {
      method: 'POST',
      token: guestToken,
      body: { mediaId: pre.json.mediaId, width: 1200, height: 900 },
    });
    return { pre, conf, bytes, sha256Hash };
  }

  before(async () => {
    fakeNowMs = Date.parse('2026-12-21T12:00:00.000Z');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventsync-test-'));
    const config = getConfig({
      DATABASE_MODE: 'local',
      LOCAL_DB_PATH: ':memory:',
      STORAGE_MODE: 'local',
      LOCAL_STORAGE_DIR: tmpDir,
      AUTH_SECRET: 'test-secret-key',
    });

    server = http.createServer((req, res) => handler(req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    config.publicApiBaseUrl = baseUrl;
    const hostAuth = createHostAuth({ googleWebClientId: 'mock' }, {
      async verifyIdToken({ idToken }) {
        if (!idToken.endsWith('@eventsync.dev')) throw new Error('invalid');
        return { getPayload: () => ({
          iss: 'https://accounts.google.com', aud: 'mock', exp: Date.now() / 1000 + 300,
          sub: idToken, email: idToken.replace(/^second-/, ''), email_verified: true,
        }) };
      },
    });
    var handler = createApp({ config, hostAuth, nowFn: () => new Date(fakeNowMs) });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not transfer an existing host to a different Google subject with the same email', async () => {
    const login = idToken => api('/auth/host/google', { method: 'POST', body: { idToken } });
    const first = await login('original@eventsync.dev');
    assert.equal(first.status, 200);
    const conflict = await login('second-original@eventsync.dev');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.token, undefined);
    assert.equal((await login('original@eventsync.dev')).json.host.id, first.json.host.id);
  });

  it('requires verified Google identity and revokes the host bearer on logout', async () => {
    const post = (path, body, token) => api('/auth/host' + path, { method: 'POST', body, token });
    const body = { email: 'owner@example.org' };
    assert.equal((await post('', body)).status, 404);
    assert.equal((await post('/request', body)).status, 404);
    assert.equal((await post('/verify', body)).status, 404);
    assert.equal((await post('/google', body)).status, 401);
    assert.equal((await post('/google', { ...body, idToken: 'invalid' })).status, 401);
    const { json } = await post('/google', { ...body, idToken: 'test@eventsync.dev' });
    assert.equal(json.host.email, 'test@eventsync.dev');
    assert.match(json.token, /^hs_/);
    assert.equal(json.access_token, undefined);
    const refreshed = await post('/refresh', {}, json.refreshToken);
    assert.equal(refreshed.status, 200);
    assert.equal((await post('/refresh', {}, json.refreshToken)).status, 401);
    assert.equal((await api('/events', { method: 'POST', token: json.token, body: {} })).status, 401);
    assert.equal((await post('/logout', {}, refreshed.json.token)).status, 200);
    assert.equal((await post('/refresh', {}, refreshed.json.refreshToken)).status, 401);
    assert.equal((await api('/events', { method: 'POST', token: json.token, body: {} })).status, 401);
  });

  it('requires explicit allowGuestViewMainGallery, enforces album isolation & gallery visibility, and exports foldered ZIP', async () => {
    const { json: hostAuth } = await api('/auth/host/google', {
      method: 'POST',
      body: { idToken: 'host@eventsync.dev', displayName: 'Maya' },
    });
    const hostToken = hostAuth.token;

    const startsAt = new Date(fakeNowMs - 60_000).toISOString();
    const endsAt = new Date(fakeNowMs + 3_600_000).toISOString();

    // Missing allowGuestViewMainGallery -> 400 VISIBILITY_SETTING_REQUIRED
    const missingVis = await api('/events', {
      method: 'POST',
      token: hostToken,
      body: { title: 'Graduation Dinner', startsAt, endsAt },
    });
    assert.equal(missingVis.status, 400);
    assert.equal(missingVis.json.code, 'VISIBILITY_SETTING_REQUIRED');

    // Create private event (allowGuestViewMainGallery = false)
    const created = await api('/events', {
      method: 'POST',
      token: hostToken,
      body: {
        title: 'Graduation Dinner',
        startsAt,
        endsAt,
        allowGuestViewMainGallery: false,
        uploadFlushMinutes: 15,
      },
    });
    assert.equal(created.status, 201);
    const { event, inviteCode } = created.json;

    // Guest A joins (idempotent on same deviceInstallId)
    const joinA1 = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Alex', deviceInstallId: 'dev-alex' },
    });
    assert.equal(joinA1.status, 200);
    assert.ok(joinA1.json.guestAlbum.id);

    const joinA2 = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Alex', deviceInstallId: 'dev-alex' },
    });
    assert.equal(joinA2.status, 200);
    assert.equal(joinA2.json.member.id, joinA1.json.member.id);
    assert.equal(joinA2.json.guestAlbum.id, joinA1.json.guestAlbum.id);
    const tokenA = joinA1.json.token;

    // Guest B joins
    const joinB = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Sam', deviceInstallId: 'dev-sam' },
    });
    assert.equal(joinB.status, 200);
    const tokenB = joinB.json.token;

    // Alex uploads a photo -> lands ONLY in Alex's album, NOT in Highlights
    const upA = await uploadPhoto(tokenA, 'toast');
    assert.equal(upA.conf.status, 200);
    assert.equal(upA.pre.json.guestAlbumId, joinA1.json.guestAlbum.id);

    // Highlights is empty until host explicitly features an item
    const hostHighlights0 = await api(`/events/${event.id}/highlights`, { token: hostToken });
    assert.equal(hostHighlights0.status, 200);
    assert.equal(hostHighlights0.json.count, 0);

    // Private gallery: Guest B gets 403 GALLERY_RESTRICTED on albums, album media, and highlights
    assert.equal((await api(`/events/${event.id}/albums`, { token: tokenB })).json.code, 'GALLERY_RESTRICTED');
    assert.equal(
      (await api(`/events/${event.id}/albums/${joinA1.json.guestAlbum.id}/media`, { token: tokenB })).json.code,
      'GALLERY_RESTRICTED'
    );
    assert.equal((await api(`/events/${event.id}/highlights`, { token: tokenB })).json.code, 'GALLERY_RESTRICTED');

    // Guest A can ALWAYS view own album via /me/album even when gallery is private
    const myAlbumA = await api('/me/album', { token: tokenA });
    assert.equal(myAlbumA.status, 200);
    assert.equal(myAlbumA.json.count, 1);

    // Host enables Event Gallery for guests and features Alex's photo
    const toggleOn = await api(`/events/${event.id}/settings`, {
      method: 'PATCH',
      token: hostToken,
      body: { allowGuestViewMainGallery: true },
    });
    assert.equal(toggleOn.status, 200);
    assert.equal(toggleOn.json.event.allow_guest_view_main_gallery, true);

    const feat = await api(`/events/${event.id}/media/${upA.pre.json.mediaId}/feature`, {
      method: 'PUT',
      token: hostToken,
    });
    assert.equal(feat.status, 200);
    assert.equal(feat.json.featured, true);

    // Now Guest B can browse Event Gallery (albums + Alex's album + Highlights) without host operational fields
    const guestAlbums = await api(`/events/${event.id}/albums`, { token: tokenB });
    assert.equal(guestAlbums.status, 200);
    const alexCard = guestAlbums.json.albums.find((a) => a.id === joinA1.json.guestAlbum.id);
    assert.ok(alexCard);
    assert.equal(alexCard.approved_count, 1);
    assert.equal(alexCard.last_seen_at, undefined);
    assert.equal(alexCard.pending_queue_count, undefined);

    const guestHighlights = await api(`/events/${event.id}/highlights`, { token: tokenB });
    assert.equal(guestHighlights.status, 200);
    assert.equal(guestHighlights.json.count, 1);

    // Host hides Alex's photo -> removed from Highlights & hidden from Guest B, still visible to Alex as 'hidden'
    const hideRes = await api(`/events/${event.id}/media/${upA.pre.json.mediaId}/moderation`, {
      method: 'PATCH',
      token: hostToken,
      body: { moderationStatus: 'hidden' },
    });
    assert.equal(hideRes.status, 200);
    assert.equal((await api(`/events/${event.id}/highlights`, { token: tokenB })).json.count, 0);
    assert.equal(
      (await api(`/events/${event.id}/albums/${joinA1.json.guestAlbum.id}/media`, { token: tokenB })).json.count,
      0
    );
    const alexOwnAfterHide = await api('/me/album', { token: tokenA });
    assert.equal(alexOwnAfterHide.json.count, 1);
    assert.equal(alexOwnAfterHide.json.media[0].moderation_status, 'hidden');

    // Featuring a hidden photo -> 409 MEDIA_NOT_APPROVED
    const featHidden = await api(`/events/${event.id}/media/${upA.pre.json.mediaId}/feature`, {
      method: 'PUT',
      token: hostToken,
    });
    assert.equal(featHidden.status, 409);
    assert.equal(featHidden.json.code, 'MEDIA_NOT_APPROVED');

    // Re-approve & export ZIP
    await api(`/events/${event.id}/media/${upA.pre.json.mediaId}/moderation`, {
      method: 'PATCH',
      token: hostToken,
      body: { moderationStatus: 'approved' },
    });
    const exp = await api(`/events/${event.id}/export`, {
      method: 'POST',
      token: hostToken,
      body: { scope: 'all' },
    });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.fileCount, 1);
    const zipBuf = Buffer.from(await (await fetch(exp.json.downloadUrl)).arrayBuffer());
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
    assert.equal(zipBuf.length, exp.json.zipSizeBytes);
    assert.ok(zipBuf.includes(upA.bytes));
    const previewPath = '/events/' + event.id + '/end-preview';
    const last = (await api(previewPath, { token: hostToken })).json.lastExportedAt;
    assert.ok(last);
    fakeNowMs += 1000;
    const original = path.join(tmpDir, upA.conf.json.asset.storage_key);
    fs.renameSync(original, original + '.missing');
    const incomplete = await api('/events/' + event.id + '/export', {
      method: 'POST', token: hostToken, body: { scope: 'all' },
    });
    assert.equal(incomplete.status, 409);
    assert.equal(incomplete.json.code, 'EXPORT_INCOMPLETE');
    assert.equal((await api(previewPath, { token: hostToken })).json.lastExportedAt, last);
  });

  it('enforces Guest Leave Event revocation, retention rules, idempotency, and rejoin capture floor', async () => {
    const { json: hostAuth } = await api('/auth/host/google', {
      method: 'POST',
      body: { idToken: 'leavehost@eventsync.dev', displayName: 'Host' },
    });
    const hostToken = hostAuth.token;
    const { json: created } = await api('/events', {
      method: 'POST',
      token: hostToken,
      body: {
        title: 'Leave Test Event',
        startsAt: new Date(fakeNowMs - 60_000).toISOString(),
        endsAt: new Date(fakeNowMs + 3_600_000).toISOString(),
        allowGuestViewMainGallery: false,
        allowGuestWithdrawOnLeave: false,
      },
    });
    const { event, inviteCode } = created;

    const join1 = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Jordan', deviceInstallId: 'dev-jordan' },
    });
    const token1 = join1.json.token;

    // Upload 1 completed photo + 1 pending presigned photo
    const done = await uploadPhoto(token1, 'done');
    assert.equal(done.conf.status, 200);
    const pendingPre = await api('/media/presign', {
      method: 'POST',
      token: token1,
      body: {
        filename: 'pending.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 128,
        sha256Hash: crypto.createHash('sha256').update('pending-bytes').digest('hex'),
        capturedAt: new Date(fakeNowMs).toISOString(),
      },
    });
    assert.equal(pendingPre.status, 200);

    // Withdraw is rejected when allowGuestWithdrawOnLeave=false
    const badLeave = await api(`/events/${event.id}/leave`, {
      method: 'POST',
      token: token1,
      body: { uploadRetention: 'withdraw' },
    });
    assert.equal(badLeave.status, 403);
    assert.equal(badLeave.json.code, 'WITHDRAW_NOT_ALLOWED');

    // Leave with default 'keep'
    const leaveRes = await api(`/events/${event.id}/leave`, {
      method: 'POST',
      token: token1,
      body: { uploadRetention: 'keep' },
    });
    assert.equal(leaveRes.status, 200);
    assert.equal(leaveRes.json.memberStatus, 'left');
    assert.equal(leaveRes.json.cancelledAssetCount, 1);
    assert.equal(leaveRes.json.retainedAssetCount, 1);

    // Old token is immediately revoked on /me and /media/confirm
    assert.equal((await api('/me', { token: token1 })).json.code, 'SESSION_REVOKED');
    assert.equal(
      (await api('/media/confirm', { method: 'POST', token: token1, body: { mediaId: pendingPre.json.mediaId } })).json
        .code,
      'SESSION_REVOKED'
    );

    // Leave endpoint is idempotent with the stale token
    const leaveRetry = await api(`/events/${event.id}/leave`, {
      method: 'POST',
      token: token1,
      body: { uploadRetention: 'keep' },
    });
    assert.equal(leaveRetry.status, 200);
    assert.equal(leaveRetry.json.alreadyLeft, true);

    // Advance time 5 minutes, Jordan rejoins -> capture_floor_at blocks photos taken while away
    const whileAwayIso = new Date(fakeNowMs + 2 * 60_000).toISOString();
    fakeNowMs += 5 * 60_000;
    const rejoin = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Jordan', deviceInstallId: 'dev-jordan' },
    });
    assert.equal(rejoin.status, 200);
    assert.equal(rejoin.json.member.rejoined, true);
    const token2 = rejoin.json.token;

    const blockedAway = await uploadPhoto(token2, 'while_away', whileAwayIso);
    assert.equal(blockedAway.pre.status, 403);
    assert.equal(blockedAway.pre.json.code, 'CAPTURED_BEFORE_REJOIN');

    const allowedNow = await uploadPhoto(token2, 'after_rejoin', new Date(fakeNowMs + 1000).toISOString());
    assert.equal(allowedNow.conf.status, 200);
  });

  it('enforces Event Manager member moderation (Mute, Remove, Ban, Unban) and Invite Lock/Rotate', async () => {
    const { json: hostAuth } = await api('/auth/host/google', {
      method: 'POST',
      body: { idToken: 'mgr@eventsync.dev', displayName: 'Manager' },
    });
    const hostToken = hostAuth.token;
    const { json: created } = await api('/events', {
      method: 'POST',
      token: hostToken,
      body: {
        title: 'Manager Test',
        startsAt: new Date(fakeNowMs - 60_000).toISOString(),
        endsAt: new Date(fakeNowMs + 3_600_000).toISOString(),
        allowGuestViewMainGallery: true,
      },
    });
    const { event, inviteCode } = created;

    const join = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Spammer', deviceInstallId: 'dev-spam' },
    });
    const memberId = join.json.member.id;
    const guestToken = join.json.token;
    for (const capturedAt of [undefined, null, '', 'invalid', 123]) {
      const invalid = await api('/media/presign', {
        method: 'POST', token: guestToken, body: { capturedAt },
      });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.json.code, 'INVALID_CAPTURED_AT');
    }
    const setMute = uploadsMuted => api(`/events/${event.id}/members/${memberId}/mute`, {
      method: 'PATCH', token: hostToken, body: { uploadsMuted },
    });
    const attempt = await uploadPhoto(guestToken, 'ok1', undefined, () => setMute(true));
    assert.equal(attempt.conf.status, 403);
    assert.equal(attempt.conf.json.code, 'MEMBER_UPLOAD_MUTED');
    await setMute(false);
    const retry = await api('/media/confirm', {
      method: 'POST', token: guestToken, body: { mediaId: attempt.pre.json.mediaId },
    });
    assert.equal(retry.status, 200);

    // Host lists members
    const listRes = await api(`/events/${event.id}/members`, { token: hostToken });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.count, 1);
    assert.equal(listRes.json.members[0].media_count, 1);

    // Mute uploads -> presign blocked with MEMBER_UPLOAD_MUTED, /me still works
    await api(`/events/${event.id}/members/${memberId}/mute`, {
      method: 'PATCH',
      token: hostToken,
      body: { uploadsMuted: true },
    });
    const mutedUp = await uploadPhoto(guestToken, 'blocked');
    assert.equal(mutedUp.pre.status, 403);
    assert.equal(mutedUp.pre.json.code, 'MEMBER_UPLOAD_MUTED');
    assert.equal((await api('/me', { token: guestToken })).status, 200);

    // Ban member with mediaAction='delete' -> token revoked, media deleted, rejoin blocked with MEMBER_BANNED
    const banRes = await api(`/events/${event.id}/members/${memberId}/ban`, {
      method: 'POST',
      token: hostToken,
      body: { mediaAction: 'delete', reason: 'Spam' },
    });
    assert.equal(banRes.status, 200);
    assert.equal(banRes.json.member.status, 'banned');
    assert.equal(banRes.json.deletedMediaCount, 1);
    assert.equal((await api('/me', { token: guestToken })).json.code, 'MEMBER_BANNED');

    const blockedRejoin = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Spammer', deviceInstallId: 'dev-spam' },
    });
    assert.equal(blockedRejoin.status, 403);
    assert.equal(blockedRejoin.json.code, 'MEMBER_BANNED');

    // Unban member -> can rejoin again
    const unbanRes = await api(`/events/${event.id}/members/${memberId}/unban`, {
      method: 'POST',
      token: hostToken,
    });
    assert.equal(unbanRes.status, 200);
    assert.equal(unbanRes.json.member.status, 'left');

    // Lock new joins -> blocks rejoin with JOINS_LOCKED
    await api(`/events/${event.id}/settings`, {
      method: 'PATCH',
      token: hostToken,
      body: { joinsLocked: true },
    });
    const lockedJoin = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Newbie', deviceInstallId: 'dev-newbie' },
    });
    assert.equal(lockedJoin.status, 403);
    assert.equal(lockedJoin.json.code, 'JOINS_LOCKED');

    // Unlock and rotate invite code -> old code returns 404, new code works
    await api(`/events/${event.id}/settings`, {
      method: 'PATCH',
      token: hostToken,
      body: { joinsLocked: false },
    });
    const rotated = await api(`/events/${event.id}/invite/rotate`, {
      method: 'POST',
      token: hostToken,
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.inviteCode, inviteCode);
    assert.equal(
      (await api(`/events/${inviteCode}/join`, { method: 'POST', body: { displayName: 'X', deviceInstallId: 'd1' } }))
        .status,
      404
    );
    assert.equal(
      (
        await api(`/events/${rotated.json.inviteCode}/join`, {
          method: 'POST',
          body: { displayName: 'X', deviceInstallId: 'd1' },
        })
      ).status,
      200
    );
  });

  it('enforces Host End Event (flush vs hard cutoff), confirm grace window, and Archive', async () => {
    const { json: hostAuth } = await api('/auth/host/google', {
      method: 'POST',
      body: { idToken: 'endhost@eventsync.dev', displayName: 'EndHost' },
    });
    const hostToken = hostAuth.token;
    const { json: created } = await api('/events', {
      method: 'POST',
      token: hostToken,
      body: {
        title: 'End Lifecycle Test',
        startsAt: new Date(fakeNowMs - 60_000).toISOString(),
        endsAt: new Date(fakeNowMs + 3_600_000).toISOString(),
        allowGuestViewMainGallery: false,
        uploadFlushMinutes: 10,
      },
    });
    const { event, inviteCode } = created;
    const join = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Guest1', deviceInstallId: 'dev-end-1' },
    });
    const guestToken = join.json.token;

    // Report heartbeat with pendingQueueCount=3 -> reflected in end-preview
    await api('/me/heartbeat', { method: 'POST', token: guestToken, body: { pendingQueueCount: 3 } });
    const preview = await api(`/events/${event.id}/end-preview`, { token: hostToken });
    assert.equal(preview.status, 200);
    assert.equal(preview.json.reportedPendingItems, 3);

    const preEndCaptureIso = new Date(fakeNowMs - 10_000).toISOString();

    // Host ends event in 'flush' mode (10 min grace)
    const endRes = await api(`/events/${event.id}/end`, {
      method: 'POST',
      token: hostToken,
      body: { mode: 'flush' },
    });
    assert.equal(endRes.status, 200);
    assert.equal(endRes.json.uploadPhase, 'flush');
    assert.equal(endRes.json.alreadyEnded, false);

    // Second End call is idempotent
    const endRes2 = await api(`/events/${event.id}/end`, {
      method: 'POST',
      token: hostToken,
      body: { mode: 'hard' },
    });
    assert.equal(endRes2.json.alreadyEnded, true);

    // New joins rejected with EVENT_ENDED
    const lateJoin = await api(`/events/${inviteCode}/join`, {
      method: 'POST',
      body: { displayName: 'Late', deviceInstallId: 'dev-late' },
    });
    assert.equal(lateJoin.status, 403);
    assert.equal(lateJoin.json.code, 'EVENT_ENDED');

    // During flush: pre-end capture succeeds, post-end capture (beyond 120s skew) rejected
    const flushOk = await uploadPhoto(guestToken, 'pre_end', preEndCaptureIso);
    assert.equal(flushOk.conf.status, 200);

    const postEndCaptureIso = new Date(fakeNowMs + 5 * 60_000).toISOString();
    const flushBlocked = await uploadPhoto(guestToken, 'post_end', postEndCaptureIso);
    assert.equal(flushBlocked.pre.status, 403);
    assert.equal(flushBlocked.pre.json.code, 'CAPTURED_AFTER_EVENT_END');

    // Archiving while flush is in progress -> 409 FLUSH_IN_PROGRESS
    const earlyArchive = await api(`/events/${event.id}/archive`, { method: 'POST', token: hostToken });
    assert.equal(earlyArchive.status, 409);
    assert.equal(earlyArchive.json.code, 'FLUSH_IN_PROGRESS');

    // Advance past flush deadline (11 min) -> presign rejected, archive succeeds, guest gets 410 EVENT_ARCHIVED
    fakeNowMs += 11 * 60_000;
    const closedUp = await uploadPhoto(guestToken, 'after_flush', preEndCaptureIso);
    assert.equal(closedUp.pre.status, 403);
    assert.equal(closedUp.pre.json.code, 'EVENT_ENDED');

    const arch = await api(`/events/${event.id}/archive`, { method: 'POST', token: hostToken });
    assert.equal(arch.status, 200);
    assert.equal(arch.json.event.status, 'archived');

    const guestArchived = await api('/me', { token: guestToken });
    assert.equal(guestArchived.status, 410);
    assert.equal(guestArchived.json.code, 'EVENT_ARCHIVED');
  });
});
