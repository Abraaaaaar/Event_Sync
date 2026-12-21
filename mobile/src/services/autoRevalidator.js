/**
 * Pure, bounded auto-revalidation controller for Members, Gallery, and Album views.
 *
 * Regression guarantees:
 * - Single-flight: never overlaps concurrent fetches.
 * - Silent vs Manual separation: automatic ticks NEVER toggle pull-to-refresh spinners.
 * - Manual pull-to-refresh joins any in-flight request and ALWAYS settles cleanly on success or error.
 * - Foreground-aware: pauses timers when backgrounded; triggers debounced silent revalidation on return.
 * - Bounded error backoff: backs off on failures (interval -> 2x -> ... -> maxBackoffMs) and resets on success.
 */

export function createAutoRevalidator({
  fetcher,
  intervalMs = 12_000,
  maxBackoffMs = 60_000,
  minFocusGapMs = 3_000,
  nowFn = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let active = false;
  let foreground = true;
  let timerId = null;
  let inFlightPromise = null;
  let lastCompletedAt = 0;
  let consecutiveFailures = 0;

  function clearScheduled() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  }

  function currentDelayMs() {
    if (consecutiveFailures <= 0) return intervalMs;
    return Math.min(maxBackoffMs, intervalMs * Math.pow(2, consecutiveFailures));
  }

  function scheduleNext() {
    clearScheduled();
    if (!active || !foreground) return;
    timerId = setTimer(() => {
      timerId = null;
      run({ manual: false }).catch(() => {});
    }, currentDelayMs());
  }

  async function run({ manual = false } = {}) {
    if (!active && !manual) return { skipped: true };

    if (inFlightPromise) {
      // Manual pull-to-refresh awaits the active request so its spinner settles cleanly
      await inFlightPromise.catch(() => {});
      return { coalesced: true };
    }

    clearScheduled();
    const promise = (async () => {
      try {
        await fetcher({ manual });
        consecutiveFailures = 0;
        lastCompletedAt = nowFn();
        return { ok: true };
      } catch (err) {
        consecutiveFailures += 1;
        if (manual) throw err;
        return { ok: false, error: err };
      } finally {
        inFlightPromise = null;
        scheduleNext();
      }
    })();

    inFlightPromise = promise;
    return promise;
  }

  return {
    start({ immediate = true } = {}) {
      active = true;
      if (immediate && foreground) {
        run({ manual: false }).catch(() => {});
      } else {
        scheduleNext();
      }
    },

    stop() {
      active = false;
      clearScheduled();
    },

    setForeground(isForeground) {
      const wasForeground = foreground;
      foreground = Boolean(isForeground);
      if (!foreground) {
        clearScheduled();
        return;
      }
      if (!wasForeground && active) {
        const elapsed = lastCompletedAt === 0 ? minFocusGapMs : nowFn() - lastCompletedAt;
        if (elapsed >= minFocusGapMs) {
          run({ manual: false }).catch(() => {});
        } else {
          scheduleNext();
        }
      }
    },

    triggerSilent({ force = false } = {}) {
      if (!active || !foreground) return Promise.resolve({ skipped: true });
      const elapsed = lastCompletedAt === 0 ? minFocusGapMs : nowFn() - lastCompletedAt;
      if (!force && elapsed < minFocusGapMs) {
        return Promise.resolve({ debounced: true });
      }
      return run({ manual: false });
    },

    triggerManual() {
      consecutiveFailures = 0;
      return run({ manual: true });
    },

    getState() {
      return {
        active,
        foreground,
        inFlight: inFlightPromise !== null,
        hasTimer: timerId !== null,
        consecutiveFailures,
        nextDelayMs: currentDelayMs(),
      };
    },
  };
}
