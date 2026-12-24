/**
 * EventSync Resilient Upload & Sync Engine (v2: Lifecycle, Halting, Terminal Error Codes & Per-Event Cleanup)
 */

const QUEUE_STORAGE_KEY = 'eventsync.upload_queue.v1';
const HASH_CACHE_KEY = 'eventsync.uploaded_hashes.v1';
const PAUSE_INTERVALS_KEY = 'eventsync.pause_intervals.v1';
const HALTED_EVENTS_KEY = 'eventsync.halted_events.v1';

export const SESSION_REVOKED_CODES = new Set([
  'SESSION_REVOKED',
  'MEMBERSHIP_REVOKED',
  'MEMBER_BANNED',
  'EVENT_ARCHIVED',
]);

export const TERMINAL_ITEM_CODES = new Set([
  'EVENT_ENDED',
  'EVENT_EXPIRED',
  'EVENT_NOT_FOUND',
  'INVALID_CAPTURED_AT',
  'INVALID_FILE_SIZE',
  'INVALID_HASH',
  'INVALID_STATE_TRANSITION',
  'CAPTURED_AFTER_EVENT_END',
  'CAPTURED_BEFORE_REJOIN',
  'BEFORE_EVENT_WINDOW',
  'AFTER_EVENT_WINDOW',

  'UNSUPPORTED_MEDIA_TYPE',
  'FILE_TOO_LARGE',
]);

export function computeBackoffMs(
  attempt,
  baseDelayMs = 1000,
  maxDelayMs = 60000,
  jitterRatio = 0.2,
  randomFn = Math.random
) {
  const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = expDelay * jitterRatio * randomFn();
  return Math.round(expDelay + jitter);
}

export function isWithinEventWindow(capturedAtIso, event, graceMinutes = 15, captureFloorIso = null) {
  if (!event) return false;
  const capturedMs = Date.parse(capturedAtIso);
  const startMs = Date.parse(event.starts_at);
  const effEndIso = event.effective_end || event.ended_at || event.ends_at;
  const endMs = Date.parse(effEndIso) + graceMinutes * 60 * 1000;
  if (Number.isNaN(capturedMs) || Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return false;
  }
  if (captureFloorIso) {
    const floorMs = Date.parse(captureFloorIso);
    if (!Number.isNaN(floorMs) && capturedMs < floorMs) {
      return false;
    }
  }
  return capturedMs >= startMs && capturedMs <= endMs;
}

export function isCapturedDuringPause(capturedAtIso, pauseIntervals = [], nowMs = Date.now(), eventId = null) {
  const capturedMs = Date.parse(capturedAtIso);
  if (Number.isNaN(capturedMs)) return false;
  return pauseIntervals.some((interval) => {
    if (eventId && interval.eventId && interval.eventId !== eventId) return false;
    const start = Number(interval.startMs);
    const end = interval.endMs == null ? nowMs : Number(interval.endMs);
    return capturedMs >= start && capturedMs <= end;
  });
}

export function createSyncEngine({
  storage,
  hashFile,
  verifySource,
  requestPresign,
  uploadBinary,
  confirmUpload,
  getNetworkState,
  onUploadConfirmed = null,
  onSessionRevoked = null,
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
  let haltedEventIds = new Set();
  let listeners = new Set();
  let initialized = false;
  let processing = false;
  let activeAbortFn = null;
  let current = null;
  let confirming = false;
  let initializing;
  const preferencesKey = 'eventsync.preferences.v1';
  const temporary = new Set(['MEMBER_UPLOAD_MUTED', 'EVENT_QUOTA_EXCEEDED']);

  async function interrupt() {
    if (!current || confirming) return;
    if (current.status === 'uploading') {
      current.status = 'queued';
      current.progress = 0;
    }
    try { await activeAbortFn?.(); } catch { /* status guard still prevents confirmation */ }
  }
  let activeEventId = null;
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
    await storage.setItem(HALTED_EVENTS_KEY, JSON.stringify(Array.from(haltedEventIds)));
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

  function applyPauseState(nextPaused, eventId = null) {
    const now = nowFn();
    if (nextPaused) {
      const openInterval = pauseIntervals.find(
        (p) => p.endMs == null && (!eventId || !p.eventId || p.eventId === eventId)
      );
      if (!openInterval) {
        pauseIntervals.push({ eventId: eventId || null, startMs: now, endMs: null });
      }
    } else {
      for (const p of pauseIntervals) {
        if (p.endMs == null && (!eventId || !p.eventId || p.eventId === eventId)) {
          p.endMs = now;
        }
      }
    }
    settings.syncPaused = pauseIntervals.some((p) => p.endMs == null);
  }

  return {
    async init() {
      if (!initializing) initializing = this.load().catch(err => { initializing = null; throw err; });
      return initializing;
    },

    async load() {
      const prefs = JSON.parse((await storage.getItem(preferencesKey)) || '{}');
      for (const key of ['wifiOnlyLargeVideos', 'autoWatchCameraRoll']) {
        if (typeof prefs[key] === 'boolean') settings[key] = prefs[key];
      }
      const rawQueue = await storage.getItem(QUEUE_STORAGE_KEY);
      const rawHashes = await storage.getItem(HASH_CACHE_KEY);
      const rawPauses = await storage.getItem(PAUSE_INTERVALS_KEY);
      const rawHalted = await storage.getItem(HALTED_EVENTS_KEY);
      queue = rawQueue ? JSON.parse(rawQueue) : [];
      uploadedHashes = new Set(rawHashes ? JSON.parse(rawHashes) : []);
      pauseIntervals = rawPauses ? JSON.parse(rawPauses) : [];
      haltedEventIds = new Set(rawHalted ? JSON.parse(rawHalted) : []);

      settings.syncPaused = pauseIntervals.some((p) => p.endMs == null);

      for (const item of queue) {
        if (item.status === 'rejected' && temporary.has(item.errorCode)) {
          item.status = 'failed';
          item.attempts = maxAttempts;
        }
        if (item.status === 'uploading' || item.status === 'hashing') {
          item.status = haltedEventIds.has(item.eventId) ? 'cancelled' : 'queued';
          item.progress = 0;
        }
      }
      // Old builds accepted non-camera media. Re-discover pending items under the new policy.
      if (verifySource) {
        for (const item of queue) {
          if (!item.cameraAssetId && ['queued', 'waiting_wifi', 'failed'].includes(item.status)) {
            item.status = 'cancelled';
            item.lastError = 'Old queue entry. Sync Roll will check the original again.';
          }
        }
      }
      initialized = true;
      await persist();
      return this.getQueue();
    },

    async ensureInitialized() {
      if (initialized) return this.getQueue();
      return this.init();
    },

    subscribe(listener) {
      listeners.add(listener);
      listener(this.getQueue(), { ...settings });
      return () => listeners.delete(listener);
    },

    getQueue(eventId = null) {
      const filtered = eventId ? queue.filter((item) => item.eventId === eventId) : queue;
      return filtered.map((item) => ({ ...item }));
    },

    getSettings() {
      return { ...settings };
    },

    getPauseIntervals() {
      return pauseIntervals.map((p) => ({ ...p }));
    },

    isEventHalted(eventId) {
      return haltedEventIds.has(eventId);
    },

    async unhaltEvent(eventId) {
      await this.ensureInitialized();
      if (haltedEventIds.has(eventId)) {
        haltedEventIds.delete(eventId);
        for (const item of queue) {
          if (item.eventId === eventId && item.status === 'cancelled' && item.resumeStatus) {
            item.status = item.resumeStatus;
            delete item.resumeStatus;
            item.lastError = null;
          }
        }
        await persist();
      }
    },

    /**
     * Immediately halts all queueing and in-flight uploads for an event (used on Leave/Ban/Revoke).
     */
    async haltEvent(eventId) {
      await this.ensureInitialized();
      haltedEventIds.add(eventId);
      if (activeEventId === eventId) await interrupt();
      for (const item of queue) {
        if (
          item.eventId === eventId &&
          ['queued', 'hashing', 'uploading', 'waiting_wifi', 'failed'].includes(item.status)
        ) {
          item.resumeStatus = item.status === 'uploading' ? 'queued' : item.status;
          item.status = 'cancelled';
          item.progress = 0;
          item.nextRetryAt = null;
          item.lastError = 'Cancelled: you left the event';
        }
      }
      await persist();
    },

    /**
     * Clears all queue items, hash cache entries, and pause intervals for a specific event.
     * Returns the localUris of cleared items so the caller can delete temporary cache copies.
     */
    async purgeEventData(eventId) {
      const removedUris = queue.filter((q) => q.eventId === eventId).map((q) => q.localUri);
      queue = queue.filter((q) => q.eventId !== eventId);
      const prefix = `${eventId}:`;
      for (const key of Array.from(uploadedHashes)) {
        if (key.startsWith(prefix)) uploadedHashes.delete(key);
      }
      pauseIntervals = pauseIntervals.filter((p) => p.eventId !== eventId);
      settings.syncPaused = pauseIntervals.some((p) => p.endMs == null);
      await persist();
      return removedUris;
    },

    async setSyncPaused(paused, eventId = null) {
      applyPauseState(Boolean(paused), eventId);
      if (paused) await interrupt();
      await persist();
      return { ...settings };
    },

    async updateSettings(patch) {
      const { syncPaused, ...rest } = patch || {};
      settings = { ...settings, ...rest };
      if (typeof syncPaused === 'boolean') {
        applyPauseState(syncPaused);
        if (syncPaused) await interrupt();
      }
      const { wifiOnlyLargeVideos, autoWatchCameraRoll } = settings;
      await storage.setItem(preferencesKey, JSON.stringify({ wifiOnlyLargeVideos, autoWatchCameraRoll }));
      await persist();
      return { ...settings };
    },

    async enqueueMedia({ event, cameraAssetId, sourceModifiedAt, localUri, filename, mimeType, sizeBytes, capturedAt, captureFloorAt = null }) {
      if (haltedEventIds.has(event.id)) {
        return { enqueued: false, reason: 'EVENT_HALTED' };
      }

      if (!isWithinEventWindow(capturedAt, event, 2, captureFloorAt)) {
        return { enqueued: false, reason: 'OUTSIDE_EVENT_WINDOW' };
      }

      if (isCapturedDuringPause(capturedAt, pauseIntervals, nowFn(), event.id)) {
        return { enqueued: false, reason: 'CAPTURED_WHILE_PAUSED' };
      }

      const existingUri = queue.find(
        (q) => q.eventId === event.id && (q.localUri === localUri || (cameraAssetId && q.cameraAssetId === cameraAssetId)) && q.status !== 'cancelled'
      );
      if (existingUri) {
        return { enqueued: false, reason: 'ALREADY_IN_QUEUE', item: existingUri };
      }

      const sha256Hash = await hashFile(localUri);
      if (haltedEventIds.has(event.id) || settings.syncPaused) return { enqueued: false, reason: 'INTERRUPTED' };
      const dedupeKey = `${event.id}:${sha256Hash}`;
      if (
        uploadedHashes.has(dedupeKey) ||
        queue.some(
          (q) =>
            q.eventId === event.id &&
            q.sha256Hash === sha256Hash &&
            q.status !== 'cancelled'
        )
      ) {
        return { enqueued: false, reason: 'DUPLICATE_HASH', sha256Hash };
      }

      const item = {
        id: `q_${nowFn()}_${Math.floor(randomFn() * 1e6)}`,
        eventId: event.id,
        cameraAssetId,
        sourceModifiedAt,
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
        errorCode: null,
        createdAt: nowFn(),
      };

      queue.push(item);
      await persist();
      return { enqueued: true, item };
    },

    async excludeItem(itemId) {
      const item = queue.find((q) => q.id === itemId);
      if (!item || ['completed', 'duplicate', 'rejected', 'cancelled'].includes(item.status)) return false;
      if (item === current && confirming) return false;
      item.status = 'excluded';
      item.progress = 0;
      if (item === current) await interrupt();
      item.lastError = null;
      await persist();
      return true;
    },

    async retryItem(itemId) {
      const item = queue.find((q) => q.id === itemId);
      if (!item || ['completed', 'duplicate', 'excluded', 'rejected', 'cancelled'].includes(item.status)) return false;
      item.status = 'queued';
      item.attempts = 0;
      item.nextRetryAt = null;
      item.lastError = null;
      item.errorCode = null;
      await persist();
      return true;
    },

    async processQueue({ token, eventId = null }) {
      if (processing || settings.syncPaused) {
        return { processed: 0, skippedReason: settings.syncPaused ? 'SYNC_PAUSED' : 'ALREADY_PROCESSING' };
      }

      processing = true;
      let processed = 0;
      let completed = 0;
      let deferredWifi = 0;
      let failed = 0;
      let rejected = 0;

      try {
        let network = await getNetworkState();
        if (!network.isConnected) {
          return { processed: 0, skippedReason: 'OFFLINE' };
        }

        const now = nowFn();
        for (const item of queue) {
          if (settings.syncPaused) break;
          if (eventId && item.eventId !== eventId) continue;
          if (haltedEventIds.has(item.eventId)) continue;
          if (!['queued', 'waiting_wifi', 'failed'].includes(item.status)) continue;
          if (item.attempts >= maxAttempts) continue;
          if (item.nextRetryAt && item.nextRetryAt > now) continue;

          if (processed || deferredWifi) network = await getNetworkState();
          if (!network.isConnected || settings.syncPaused) break;
          if (haltedEventIds.has(item.eventId) || !['queued','waiting_wifi','failed'].includes(item.status)) continue;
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
          item.errorCode = null;
          current = item;
          activeEventId = item.eventId;
          await persist();

          try {
            if (item.status !== 'uploading') continue;
            await verifySource?.(item);
            if (item.status !== 'uploading') continue;
            const presign = await requestPresign(token, {
              eventId: item.eventId,
              filename: item.filename,
              mimeType: item.mimeType,
              sizeBytes: item.sizeBytes,
              sha256Hash: item.sha256Hash,
              capturedAt: item.capturedAt,
            });

            if (item.status !== 'uploading') continue;
            if (haltedEventIds.has(item.eventId)) {
              item.status = 'cancelled';
              item.progress = 0;
              await persist();
              continue;
            }

            if (presign.duplicate) {
              item.status = 'duplicate';
              item.mediaId = presign.mediaId;
              item.progress = 1;
              uploadedHashes.add(`${item.eventId}:${item.sha256Hash}`);
              completed++;
              await persist();
              if (typeof onUploadConfirmed === 'function') {
                await onUploadConfirmed(item).catch(() => {});
              }
              continue;
            }

            item.mediaId = presign.mediaId;
            await uploadBinary({
              uploadUrl: presign.uploadUrl,
              localUri: item.localUri,
              mimeType: item.mimeType,
              headers: presign.headers || { 'Content-Type': item.mimeType },
              onProgress: (ratio) => {
                if (item.status !== 'uploading') return;
                item.progress = Math.max(0.05, Math.min(0.95, ratio));
                emit();
              },
              registerAbort: (abortFn) => {
                activeAbortFn = abortFn;
              },
            });

            if (item.status !== 'uploading') continue;
            if (haltedEventIds.has(item.eventId)) {
              item.status = 'cancelled';
              item.progress = 0;
              await persist();
              continue;
            }

            confirming = true;
            await confirmUpload(token, { mediaId: presign.mediaId });
            if (item.status !== 'uploading' || haltedEventIds.has(item.eventId)) continue;

            item.status = 'completed';
            item.progress = 1;
            item.nextRetryAt = null;
            uploadedHashes.add(`${item.eventId}:${item.sha256Hash}`);
            completed++;
            await persist();
            if (typeof onUploadConfirmed === 'function') {
              await onUploadConfirmed(item).catch(() => {});
            }
          } catch (err) {
            const code = err?.code || null;

            if (item.status !== 'uploading') continue;
            if (haltedEventIds.has(item.eventId)) {
              item.status = 'cancelled';
              item.progress = 0;
              item.nextRetryAt = null;
              await persist();
              continue;
            }

            if (code && SESSION_REVOKED_CODES.has(code)) {
              item.status = 'cancelled';
              item.errorCode = code;
              item.lastError = err?.message || 'Session revoked';
              item.progress = 0;
              haltedEventIds.add(item.eventId);
              await persist();
              if (typeof onSessionRevoked === 'function') {
                await onSessionRevoked(item.eventId, code, err?.message).catch(() => {});
              }
              break;
            }

            if (temporary.has(code)) {
              item.status = 'failed';
              item.errorCode = code;
              item.progress = 0;
              item.lastError = err.message;
              item.nextRetryAt = nowFn() + 30000;
              await persist();
              break;
            }

            if (code && TERMINAL_ITEM_CODES.has(code)) {
              item.status = 'rejected';
              item.errorCode = code;
              item.lastError = err?.message || 'Rejected by event rules';
              item.progress = 0;
              item.nextRetryAt = null;
              rejected++;
              await persist();
              continue;
            }

            item.attempts += 1;
            item.errorCode = code;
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
          } finally {
            confirming = false;
            current = null;
            activeAbortFn = null;
            activeEventId = null;
          }
        }

        return { processed, completed, deferredWifi, failed, rejected };
      } finally {
        processing = false;
      }
    },
  };
}
