/**
 * Pure notification deduplication & rate-limiting dispatcher.
 * - Suppresses duplicate payloads with identical state signatures.
 * - Coalesces rapid-fire non-forced updates within `minIntervalMs` into a single trailing dispatch.
 * - Allows user-initiated state transitions (`force: true`, e.g., Pause/Resume tap) immediately
 *   unless the exact same state was already dispatched.
 */

export function buildNotificationSignature(payload) {
  if (!payload) return '';
  return [
    String(payload.eventTitle || ''),
    Boolean(payload.syncPaused) ? '1' : '0',
    Number(payload.pendingCount || 0),
    String(payload.statusText || ''),
  ].join('|');
}

export function createNotificationDispatcher({
  send,
  minIntervalMs = 3000,
  nowFn = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let lastSentSignature = null;
  let lastSentAt = 0;
  let pendingPayload = null;
  let pendingSignature = null;
  let timerId = null;

  function cancelPending() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    pendingPayload = null;
    pendingSignature = null;
  }

  async function flushNow(payload, signature) {
    cancelPending();
    lastSentSignature = signature;
    lastSentAt = nowFn();
    await send(payload);
    return { status: 'sent', signature };
  }

  return {
    async dispatch(payload, { force = false } = {}) {
      const signature = buildNotificationSignature(payload);

      // Suppress identical state when nothing newer is pending
      if (signature === lastSentSignature && pendingPayload === null) {
        return { status: 'deduped', signature };
      }

      // If a pending update reverts back to what's already displayed, cancel it
      if (signature === lastSentSignature && pendingPayload !== null) {
        cancelPending();
        return { status: 'deduped', signature };
      }

      const elapsed = lastSentAt === 0 ? minIntervalMs : nowFn() - lastSentAt;
      if (force || elapsed >= minIntervalMs) {
        return flushNow(payload, signature);
      }

      // Coalesce rapid updates inside the rate-limit window
      if (signature === pendingSignature) {
        return { status: 'coalesced', signature };
      }

      pendingPayload = { ...payload };
      pendingSignature = signature;

      if (timerId === null) {
        const waitMs = Math.max(0, minIntervalMs - elapsed);
        timerId = setTimer(() => {
          timerId = null;
          const nextPayload = pendingPayload;
          const nextSig = pendingSignature;
          pendingPayload = null;
          pendingSignature = null;
          if (nextPayload && nextSig && nextSig !== lastSentSignature) {
            lastSentSignature = nextSig;
            lastSentAt = nowFn();
            Promise.resolve(send(nextPayload)).catch(() => {});
          }
        }, waitMs);
      }

      return { status: 'throttled', signature };
    },

    reset() {
      cancelPending();
      lastSentSignature = null;
      lastSentAt = 0;
    },

    getState() {
      return {
        lastSentSignature,
        lastSentAt,
        hasPending: pendingPayload !== null,
      };
    },
  };
}

/**
 * Deduplicates duplicate notification action callbacks (e.g., headless TaskManager
 * + getLastNotificationResponseAsync + foreground listener firing for the same tap).
 */
export function createActionDeduplicator({ windowMs = 800, nowFn = () => Date.now() } = {}) {
  let lastKey = null;
  let lastAt = 0;

  return {
    shouldProcess(actionId, responseKey = null) {
      if (!actionId) return false;
      const now = nowFn();
      const key = responseKey ? `${actionId}:${responseKey}` : actionId;
      if (responseKey && key === lastKey) {
        return false;
      }
      if (key === lastKey && now - lastAt < windowMs) {
        return false;
      }
      lastKey = key;
      lastAt = now;
      return true;
    },

    reset() {
      lastKey = null;
      lastAt = 0;
    },
  };
}
