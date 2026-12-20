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

describe('End-to-End Backend API & Bulk ZIP Export Integration', () => {
  let server;
  let baseUrl;
  let tmpDir;

  before(async () => {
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
    var handler = createApp({ config });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs the full host + guest + presign + upload + dedupe + moderate + ZIP export lifecycle', async () => {
    // 1. Host authenticates
    const authRes = await fetch(`${baseUrl}/auth/host`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'host@eventsync.dev', displayName: 'Maya' }),
    });
    assert.equal(authRes.status, 200);
    const { token: hostToken } = await authRes.json();

    // 2. Host creates an active event
    const startsAt = new Date(Date.now() - 60_000).toISOString();
    const endsAt = new Date(Date.now() + 3_600_000).toISOString();
    const createRes = await fetch(`${baseUrl}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hostToken}` },
      body: JSON.stringify({ title: 'Graduation Dinner', startsAt, endsAt }),
    });
    assert.equal(createRes.status, 201);
    const { event, inviteCode, qrPayload } = await createRes.json();
    assert.equal(qrPayload, `eventsync://join/${inviteCode}`);

    // 3. Guest joins anonymously with invite code
    const joinRes = await fetch(`${baseUrl}/events/${inviteCode}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Alex' }),
    });
    assert.equal(joinRes.status, 200);
    const { token: guestToken } = await joinRes.json();

    // 4. Guest requests presigned upload URL for photo #1
    const photoBytes = Buffer.from('FAKE_JPEG_BINARY_DATA_PHOTO_ONE');
    const photoHash = crypto.createHash('sha256').update(photoBytes).digest('hex');
    const presignRes = await fetch(`${baseUrl}/media/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestToken}` },
      body: JSON.stringify({
        filename: 'toast.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: photoBytes.length,
        sha256Hash: photoHash,
        capturedAt: new Date().toISOString(),
      }),
    });
    assert.equal(presignRes.status, 200);
    const presignData = await presignRes.json();
    assert.equal(presignData.duplicate, false);
    assert.ok(presignData.uploadUrl);

    // 5. Guest uploads directly to presigned URL
    const putRes = await fetch(presignData.uploadUrl, {
      method: 'PUT',
      headers: presignData.headers,
      body: photoBytes,
    });
    assert.equal(putRes.status, 200);

    // 6. Guest confirms upload
    const confirmRes = await fetch(`${baseUrl}/media/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestToken}` },
      body: JSON.stringify({ mediaId: presignData.mediaId, width: 4032, height: 3024 }),
    });
    assert.equal(confirmRes.status, 200);

    // 7. Re-requesting presign with identical SHA-256 returns duplicate: true
    const dupRes = await fetch(`${baseUrl}/media/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestToken}` },
      body: JSON.stringify({
        filename: 'toast_copy.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: photoBytes.length,
        sha256Hash: photoHash,
        capturedAt: new Date().toISOString(),
      }),
    });
    assert.equal(dupRes.status, 200);
    const dupData = await dupRes.json();
    assert.equal(dupData.duplicate, true);

    // 8. Host lists gallery & triggers bulk ZIP export
    const galleryRes = await fetch(`${baseUrl}/events/${event.id}/media`, {
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.equal(galleryRes.status, 200);
    const gallery = await galleryRes.json();
    assert.equal(gallery.count, 1);
    assert.equal(gallery.media[0].contributor_name, 'Alex');

    const exportRes = await fetch(`${baseUrl}/events/${event.id}/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.equal(exportRes.status, 200);
    const exportData = await exportRes.json();
    assert.equal(exportData.fileCount, 1);
    assert.ok(exportData.downloadUrl);

    // Verify downloaded ZIP starts with PK\x03\x04 local file header signature
    const zipRes = await fetch(exportData.downloadUrl);
    assert.equal(zipRes.status, 200);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);

    // 9. Host moderates/deletes the photo
    const delRes = await fetch(`${baseUrl}/events/${event.id}/media/${presignData.mediaId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.equal(delRes.status, 200);

    const galleryAfter = await (
      await fetch(`${baseUrl}/events/${event.id}/media`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      })
    ).json();
    assert.equal(galleryAfter.count, 0);
  });
});
