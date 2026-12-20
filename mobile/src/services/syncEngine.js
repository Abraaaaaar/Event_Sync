/**
 * EventSync Resilient Upload & Sync Engine (Phase 5 + Option 2 Pause Intervals)
 *
 * Features:
 * - Persistent local queue (AsyncStorage in React Native, pluggable store for tests)
 * - Persistent pause intervals: photos captured in the stock phone camera while
 *   Sync is Paused (via notification toggle or in-app) are permanently skipped
 * - SHA-256 duplicate-file hashing (prevents re-uploads across retries & re-scans)
 * - Strict event time-window filtering (privacy guard)
 * - Wi-Fi-only gating for large videos (configurable threshold)
 * - Automatic retry with exponential backoff + jitter & progress tracking
 */

const QUEUE_STORAGE_KEY = 'eventsync.upload_queue.v1';
const HASH_CACHE_KEY = 'eventsync.uploaded_hashes.v1';
const PAUSE_INTERVALS_KEY = 'eventsync.pause_intervals.v1';

export function computeBackoffMs(attempt, baseDelayMs = 1000, maxDelayMs = 60000, jitterRatio = 0.2, randomFn = Math.random) {
  const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = expDelay * jitterRatio * randomFn();
  return Math.round(expDelay + jitter);
}

export function isWithinEventWindow(capturedAtIso, event, graceMinutes = 15) {
  if (!event) return false;
  const capturedMs = Date.parse(capturedAtIso);
  const startMs = Date.parse(event.starts_at);
  const endMs = Date.parse(event.ends_at) + graceMinutes * 60 * 1000;
  if (Number.isNaN(capturedMs) || Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return false;
  }
  return capturedMs >= startMs && capturedMs <= endMs;
}

export function isCapturedDuringPause(capturedAtIso, pauseIntervals = [], nowMs = Date.now()) {
  const capturedMs = Date.parse(capturedAtIso);
  if (Number.isNaN(capturedMs)) return false;
  return pauseIntervals.some((interval) => {
    const start = Number(interval.startMs);
    const end = interval.endMs == null ? nowMs : Number(interval.endMs);
    return capturedMs >= start && capturedMs <= end;
  });
}

export function createSyncEngine({
  storage,
  hashFile,
  requestPresign,
  uploadBinary,
  confirmUpload,
  getNetworkState,
  nowFn = () => Date.now(),
  randomFn = Math.random,
  maxAttempts = 5,
  baseDelayMs = 1000,
  maxDelayMs = 60000,
  largeVideoThresholdBytes = 15 * 1024 * 1024,
}) {
  let queue = [];
  let uploadedHashes = new Set();
  let pauseIntervals = [];
  let listeners = new Set();
  let processing = false;
  let settings = {
    syncPaused: false,
    wifiOnlyLargeVideos: true,
    largeVideoThresholdBytes,
    autoWatchCameraRoll: true,
  };

  async function persist() {
    await storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
    await storage.setItem(HASH_CACHE_KEY, JSON.stringify(Array.from(uploadedHashes)));
    await storage.setItem(PAUSE_INTERVALS_KEY, JSON.stringify(pauseIntervals));
    emit();
  }

  function emit() {
    const snapshot = queue.map((item) => ({ ...item }));
    for (const listener of listeners) {
      try {
        listener(snapshot, { ...settings });
      } catch {
        // Ignore subscriber UI errors
      }
    }
  }

  function applyPauseState(nextPaused) {
    const now = nowFn();
    const openInterval = pauseIntervals.find((p) => p.endMs == null);
    if (nextPaused && !openInterval) {
      pauseIntervals.push({ startMs: now, endMs: null });
    } else if (!nextPaused && openInterval) {
      openInterval.endMs = now;
    }
    settings.syncPaused = Boolean(nextPaused);
  }

  return {
    async init() {
      const rawQueue = await storage.getItem(QUEUE_STORAGE_KEY);
      const rawHashes = await storage.getItem(HASH_CACHE_KEY);
      const rawPauses = await storage.getItem(PAUSE_INTERVALS_KEY);
      queue = rawQueue ? JSON.parse(rawQueue) : [];
      uploadedHashes = new Set(rawHashes ? JSON.parse(rawHashes) : []);
      pauseIntervals = rawPauses ? JSON.parse(rawPauses) : [];

      // Restore paused state if an open pause interval exists
      settings.syncPaused = pauseIntervals.some((p) => p.endMs == null);

      // Recover any items that were mid-flight when the app was killed by the OS
      for (const item of queue) {
        if (item.status === 'uploading' || item.status === 'hashing') {
          item.status = 'queued';
          item.progress = 0;
        }
      }
      await persist();
      return this.getQueue();
    },

    subscribe(listener) {
      listeners.add(listener);
      listener(this.getQueue(), { ...settings });
      return () => listeners.delete(listener);
    },

    getQueue() {
      return queue.map((item) => ({ ...item }));
    },

    getSettings() {
      return { ...settings };
    },

    getPauseIntervals() {
      return pauseIntervals.map((p) => ({ ...p }));
    },

    async setSyncPaused(paused) {
      applyPauseState(Boolean(paused));
      await persist();
      return { ...settings };
    },

    async updateSettings(patch) {
      const { syncPaused, ...rest } = patch || {};
      settings = { ...settings, ...rest };
      if (typeof syncPaused === 'boolean') {
        applyPauseState(syncPaused);
      }
      await persist();
      return { ...settings };
    },

    /**
     * Enqueues a captured photo or video after validating event window,
     * pause intervals (from notification/in-app toggle), and SHA-256 deduplication.
     */
    async enqueueMedia({ event, localUri, filename, mimeType, sizeBytes, capturedAt }) {
      if (!isWithinEventWindow(capturedAt, event)) {
        return { enqueued: false, reason: 'OUTSIDE_EVENT_WINDOW' };
      }

      if (isCapturedDuringPause(capturedAt, pauseIntervals, nowFn())) {
        return { enqueued: false, reason: 'CAPTURED_WHILE_PAUSED' };
      }

      const existingUri = queue.find(
        (q) => q.eventId === event.id && q.localUri === localUri && q.status !== 'excluded'
      );
      if (existingUri) {
        return { enqueued: false, reason: 'ALREADY_IN_QUEUE', item: existingUri };
      }

      const sha256Hash = await hashFile(localUri);
      const dedupeKey = `${event.id}:${sha256Hash}`;
      if (
        uploadedHashes.has(dedupeKey) ||
        queue.some((q) => q.eventId === event.id && q.sha256Hash === sha256Hash && q.status !== 'excluded')
      ) {
        return { enqueued: false, reason: 'DUPLICATE_HASH', sha256Hash };
      }

      const item = {
        id: `q_${nowFn()}_${Math.floor(randomFn() * 1e6)}`,
        eventId: event.id,
        localUri,
        filename,
        mimeType,
        sizeBytes,
        capturedAt,
        sha256Hash,
        status: 'queued',
        progress: 0,
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
        createdAt: nowFn(),
      };

      queue.push(item);
      await persist();
      return { enqueued: true, item };
    },

    async excludeItem(itemId) {
      const item = queue.find((q) => q.id === itemId);
      if (!item || item.status === 'completed') return false;
      item.status = 'excluded';
      item.lastError = null;
      await persist();
      return true;
    },

    async retryItem(itemId) {
      const item = queue.find((q) => q.id === itemId);
      if (!item || item.status === 'completed' || item.status === 'excluded') return false;
      item.status = 'queued';
      item.nextRetryAt = null;
      item.lastError = null;
      await persist();
      return true;
    },

    /**
     * Processes all eligible items in the persistent queue sequentially.
     */
    async processQueue({ token }) {
      if (processing || settings.syncPaused) {
        return { processed: 0, skippedReason: settings.syncPaused ? 'SYNC_PAUSED' : 'ALREADY_PROCESSING' };
      }

      processing = true;
      let processed = 0;
      let completed = 0;
      let deferredWifi = 0;
      let failed = 0;

      try {
        const network = await getNetworkState();
        if (!network.isConnected) {
          return { processed: 0, skippedReason: 'OFFLINE' };
        }

        const now = nowFn();
        for (const item of queue) {
          if (settings.syncPaused) break;
          if (!['queued', 'waiting_wifi', 'failed'].includes(item.status)) continue;
          if (item.attempts >= maxAttempts) continue;
          if (item.nextRetryAt && item.nextRetryAt > now) continue;

          const isLargeVideo =
            String(item.mimeType || '').startsWith('video/') &&
            Number(item.sizeBytes || 0) >= settings.largeVideoThresholdBytes;

          if (isLargeVideo && settings.wifiOnlyLargeVideos && !network.isWifi) {
            item.status = 'waiting_wifi';
            item.lastError = 'Waiting for Wi-Fi (large video)';
            deferredWifi++;
            await persist();
            continue;
          }

          processed++;
          item.status = 'uploading';
          item.progress = 0.05;
          item.lastError = null;
          await persist();

          try {
            const presign = await requestPresign(token, {
              eventId: item.eventId,
              filename: item.filename,
              mimeType: item.mimeType,
              sizeBytes: item.sizeBytes,
              sha256Hash: item.sha256Hash,
              capturedAt: item.capturedAt,
            });

            if (presign.duplicate) {
              item.status = 'duplicate';
              item.mediaId = presign.mediaId;
              item.progress = 1;
              uploadedHashes.add(`${item.eventId}:${item.sha256Hash}`);
              completed++;
              await persist();
              continue;
            }

            item.mediaId = presign.mediaId;
            await uploadBinary({
              uploadUrl: presign.uploadUrl,
              localUri: item.localUri,
              mimeType: item.mimeType,
              headers: presign.headers || { 'Content-Type': item.mimeType },
              onProgress: (ratio) => {
                item.progress = Math.max(0.05, Math.min(0.95, ratio));
                emit();
              },
            });

            await confirmUpload(token, { mediaId: presign.mediaId });

            item.status = 'completed';
            item.progress = 1;
            item.nextRetryAt = null;
            uploadedHashes.add(`${item.eventId}:${item.sha256Hash}`);
            completed++;
            await persist();
          } catch (err) {
            item.attempts += 1;
            item.lastError = err?.message || 'Upload failed';
            item.progress = 0;

            if (item.attempts >= maxAttempts) {
              item.status = 'failed';
              item.nextRetryAt = null;
            } else {
              item.status = 'queued';
              const backoff = computeBackoffMs(item.attempts, baseDelayMs, maxDelayMs, 0.2, randomFn);
              item.nextRetryAt = nowFn() + backoff;
            }
            failed++;
            await persist();
          }
        }

        return { processed, completed, deferredWifi, failed };
      } finally {
        processing = false;
      }
    },
  };
}
