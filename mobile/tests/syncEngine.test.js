import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createSyncEngine, computeBackoffMs } from '../src/services/syncEngine.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    async getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async setItem(k, v) {
      map.set(k, v);
    },
  };
}

const activeEvent = {
  id: 'evt-100',
  title: 'Test Wedding',
  invite_code: 'WED100',
  starts_at: '2026-12-19T12:00:00.000Z',
  ends_at: '2026-12-19T18:00:00.000Z',
  expires_at: '2027-01-18T18:00:00.000Z',
  max_storage_bytes: 5_000_000_000,
  used_storage_bytes: 0,
};

describe('Mobile Resilient Upload Queue & Sync Engine', () => {
  it('computes exponential backoff with bounded max delay', () => {
    assert.equal(computeBackoffMs(1, 1000, 10000, 0), 1000);
    assert.equal(computeBackoffMs(2, 1000, 10000, 0), 2000);
    assert.equal(computeBackoffMs(3, 1000, 10000, 0), 4000);
    assert.equal(computeBackoffMs(6, 1000, 10000, 0), 10000);
  });

  it('rejects out-of-window photos and deduplicates identical SHA-256 hashes', async () => {
    const storage = createMemoryStorage();
    const engine = createSyncEngine({
      storage,
      hashFile: async (uri) => crypto.createHash('sha256').update(uri.includes('dup') ? 'SAME_CONTENT' : uri).digest('hex'),
      requestPresign: async () => ({ duplicate: false, mediaId: 'm1', uploadUrl: 'https://example.test/put' }),
      uploadBinary: async () => {},
      confirmUpload: async () => ({}),
      getNetworkState: async () => ({ isConnected: true, isWifi: true }),
    });
    await engine.init();

    const outside = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///old_photo.jpg',
      filename: 'old_photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 500_000,
      capturedAt: '2026-12-19T10:00:00.000Z',
    });
    assert.equal(outside.enqueued, false);
    assert.equal(outside.reason, 'OUTSIDE_EVENT_WINDOW');

    const first = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///dup_a.jpg',
      filename: 'dup_a.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 500_000,
      capturedAt: '2026-12-19T14:00:00.000Z',
    });
    assert.equal(first.enqueued, true);

    const second = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///dup_b.jpg',
      filename: 'dup_b.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 500_000,
      capturedAt: '2026-12-19T14:01:00.000Z',
    });
    assert.equal(second.enqueued, false);
    assert.equal(second.reason, 'DUPLICATE_HASH');
  });

  it('skips normal-camera photos captured during a notification Pause Sync interval even after resuming', async () => {
    const storage = createMemoryStorage();
    let clock = Date.parse('2026-12-19T14:00:00.000Z');

    const engine = createSyncEngine({
      storage,
      hashFile: async (uri) => crypto.createHash('sha256').update(uri).digest('hex'),
      requestPresign: async () => ({ duplicate: false, mediaId: 'm-ok', uploadUrl: 'https://r2.test/put' }),
      uploadBinary: async () => {},
      confirmUpload: async () => ({}),
      getNetworkState: async () => ({ isConnected: true, isWifi: true }),
      nowFn: () => clock,
    });
    await engine.init();

    // User taps Pause Sync in notification shade at 14:05
    clock = Date.parse('2026-12-19T14:05:00.000Z');
    await engine.setSyncPaused(true);

    // User resumes Sync at 14:10
    clock = Date.parse('2026-12-19T14:10:00.000Z');
    await engine.setSyncPaused(false);

    // Camera-roll watcher scans 3 photos: before pause, during pause, after resume
    const beforePause = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///before.jpg',
      filename: 'before.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1_000_000,
      capturedAt: '2026-12-19T14:02:00.000Z',
    });
    assert.equal(beforePause.enqueued, true);

    const duringPause = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///private_shot.jpg',
      filename: 'private_shot.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1_000_000,
      capturedAt: '2026-12-19T14:07:00.000Z',
    });
    assert.equal(duringPause.enqueued, false);
    assert.equal(duringPause.reason, 'CAPTURED_WHILE_PAUSED');

    const afterResume = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///after.jpg',
      filename: 'after.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1_000_000,
      capturedAt: '2026-12-19T14:12:00.000Z',
    });
    assert.equal(afterResume.enqueued, true);
  });

  it('retries failed uploads with exponential backoff and persists queue across restarts', async () => {
    const storage = createMemoryStorage();
    let clock = 1_700_000_000_000;
    let uploadCalls = 0;

    const makeEngine = () =>
      createSyncEngine({
        storage,
        hashFile: async (uri) => crypto.createHash('sha256').update(uri).digest('hex'),
        requestPresign: async () => ({ duplicate: false, mediaId: 'm-retry', uploadUrl: 'https://r2.test/put' }),
        uploadBinary: async ({ onProgress }) => {
          uploadCalls++;
          onProgress(0.5);
          if (uploadCalls < 3) {
            throw new Error('Temporary network timeout');
          }
          onProgress(1);
        },
        confirmUpload: async () => ({ ok: true }),
        getNetworkState: async () => ({ isConnected: true, isWifi: true }),
        nowFn: () => clock,
        randomFn: () => 0,
        baseDelayMs: 1000,
        maxAttempts: 4,
      });

    const engine1 = makeEngine();
    await engine1.init();
    await engine1.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///shot1.jpg',
      filename: 'shot1.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 2_000_000,
      capturedAt: '2026-12-19T15:00:00.000Z',
    });

    const run1 = await engine1.processQueue({ token: 'guest-jwt' });
    assert.equal(run1.failed, 1);
    assert.equal(engine1.getQueue()[0].attempts, 1);
    assert.equal(engine1.getQueue()[0].nextRetryAt, clock + 1000);

    const engine2 = makeEngine();
    await engine2.init();
    assert.equal(engine2.getQueue().length, 1);
    assert.equal(engine2.getQueue()[0].attempts, 1);

    clock += 500;
    const earlyRun = await engine2.processQueue({ token: 'guest-jwt' });
    assert.equal(earlyRun.processed, 0);

    clock += 600;
    const run2 = await engine2.processQueue({ token: 'guest-jwt' });
    assert.equal(run2.failed, 1);
    assert.equal(engine2.getQueue()[0].attempts, 2);
    assert.equal(engine2.getQueue()[0].nextRetryAt, clock + 2000);

    clock += 2100;
    const run3 = await engine2.processQueue({ token: 'guest-jwt' });
    assert.equal(run3.completed, 1);
    assert.equal(engine2.getQueue()[0].status, 'completed');
    assert.equal(engine2.getQueue()[0].progress, 1);
  });

  it('defers large videos on cellular when Wi-Fi Only is enabled and respects 1-tap Pause Sync', async () => {
    const storage = createMemoryStorage();
    let isWifi = false;

    const engine = createSyncEngine({
      storage,
      hashFile: async (uri) => crypto.createHash('sha256').update(uri).digest('hex'),
      requestPresign: async () => ({ duplicate: false, mediaId: 'vid-1', uploadUrl: 'https://r2.test/put' }),
      uploadBinary: async () => {},
      confirmUpload: async () => ({}),
      getNetworkState: async () => ({ isConnected: true, isWifi }),
      largeVideoThresholdBytes: 15 * 1024 * 1024,
    });
    await engine.init();

    await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///4k_clip.mp4',
      filename: '4k_clip.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 50 * 1024 * 1024,
      capturedAt: '2026-12-19T15:30:00.000Z',
    });

    const cellularRun = await engine.processQueue({ token: 'guest-jwt' });
    assert.equal(cellularRun.deferredWifi, 1);
    assert.equal(engine.getQueue()[0].status, 'waiting_wifi');

    isWifi = true;
    await engine.updateSettings({ syncPaused: true });
    const pausedRun = await engine.processQueue({ token: 'guest-jwt' });
    assert.equal(pausedRun.skippedReason, 'SYNC_PAUSED');

    await engine.updateSettings({ syncPaused: false });
    const wifiRun = await engine.processQueue({ token: 'guest-jwt' });
    assert.equal(wifiRun.completed, 1);
    assert.equal(engine.getQueue()[0].status, 'completed');
  });

  it('halts events on leave, aborts active upload, blocks new enqueue, and purges event data', async () => {
    const storage = createMemoryStorage();
    let aborted = false;
    const engine = createSyncEngine({
      storage,
      hashFile: async (uri) => crypto.createHash('sha256').update(uri).digest('hex'),
      requestPresign: async () => ({ duplicate: false, mediaId: 'm-abort', uploadUrl: 'https://r2.test/put' }),
      uploadBinary: async ({ registerAbort }) => {
        await new Promise((resolve, reject) => {
          registerAbort(() => {
            aborted = true;
            reject(new Error('Aborted'));
          });
          setTimeout(resolve, 200);
        });
      },
      confirmUpload: async () => ({}),
      getNetworkState: async () => ({ isConnected: true, isWifi: true }),
    });
    await engine.init();

    await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///cache/eventsync_1.jpg',
      filename: 'eventsync_1.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1000,
      capturedAt: '2026-12-19T14:00:00.000Z',
    });

    const runPromise = engine.processQueue({ token: 'guest-jwt' });
    await new Promise((r) => setTimeout(r, 20));
    await engine.haltEvent(activeEvent.id);
    await runPromise;

    assert.equal(aborted, true);
    assert.equal(engine.isEventHalted(activeEvent.id), true);
    assert.equal(engine.getQueue()[0].status, 'cancelled');

    const blocked = await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///cache/eventsync_2.jpg',
      filename: 'eventsync_2.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1000,
      capturedAt: '2026-12-19T14:05:00.000Z',
    });
    assert.equal(blocked.enqueued, false);
    assert.equal(blocked.reason, 'EVENT_HALTED');

    const uris = await engine.purgeEventData(activeEvent.id);
    assert.deepEqual(uris, ['file:///cache/eventsync_1.jpg']);
    assert.equal(engine.getQueue().length, 0);
  });

  it('moves terminal error codes straight to rejected and triggers onSessionRevoked on SESSION_REVOKED', async () => {
    const storage = createMemoryStorage();
    let revokedCode = null;
    let mode = 'ended';

    const engine = createSyncEngine({
      storage,
      hashFile: async (uri) => crypto.createHash('sha256').update(uri).digest('hex'),
      requestPresign: async () => {
        if (mode === 'ended') {
          throw Object.assign(new Error('Event ended'), { code: 'EVENT_ENDED' });
        }
        throw Object.assign(new Error('Banned'), { code: 'MEMBER_BANNED' });
      },
      uploadBinary: async () => {},
      confirmUpload: async () => ({}),
      onSessionRevoked: async (_eventId, code) => {
        revokedCode = code;
      },
      getNetworkState: async () => ({ isConnected: true, isWifi: true }),
    });
    await engine.init();

    await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///late.jpg',
      filename: 'late.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 500,
      capturedAt: '2026-12-19T14:00:00.000Z',
    });

    const res1 = await engine.processQueue({ token: 'guest-jwt' });
    assert.equal(res1.rejected, 1);
    assert.equal(engine.getQueue()[0].status, 'rejected');
    assert.equal(engine.getQueue()[0].attempts, 0);

    mode = 'banned';
    await engine.enqueueMedia({
      event: activeEvent,
      localUri: 'file:///banned.jpg',
      filename: 'banned.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 500,
      capturedAt: '2026-12-19T14:05:00.000Z',
    });
    await engine.processQueue({ token: 'guest-jwt' });
    assert.equal(revokedCode, 'MEMBER_BANNED');
    assert.equal(engine.isEventHalted(activeEvent.id), true);
  });

  it('keeps live state intact on ensureInitialized() and closes all pause intervals on resume', async () => {
    const storage = createMemoryStorage();
    let clock = Date.parse('2026-12-19T14:00:00.000Z');
    const engine = createSyncEngine({
      storage,
      hashFile: async (uri) => crypto.createHash('sha256').update(uri).digest('hex'),
      requestPresign: async () => ({ duplicate: false, mediaId: 'm-1', uploadUrl: 'https://r2.test/put' }),
      uploadBinary: async () => {},
      confirmUpload: async () => ({}),
      getNetworkState: async () => ({ isConnected: true, isWifi: true }),
      nowFn: () => clock,
    });

    await engine.ensureInitialized();
    await engine.setSyncPaused(true, activeEvent.id);
    assert.equal(engine.getSettings().syncPaused, true);

    clock += 5000;
    await engine.ensureInitialized();
    await engine.setSyncPaused(false, activeEvent.id);
    assert.equal(engine.getSettings().syncPaused, false);
    assert.equal(engine.getPauseIntervals().every((p) => p.endMs !== null), true);
  });
});
