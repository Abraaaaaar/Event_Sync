import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAutoRevalidator } from '../src/services/autoRevalidator.js';

describe('Bounded Foreground-Aware Auto-Revalidator', () => {
  it('runs initial silent fetch, schedules bounded ticks, and prevents overlapping requests', async () => {
    let clock = 10_000;
    let calls = 0;
    let scheduledMs = null;
    let scheduledFn = null;
    let resolveInFlight = null;

    const revalidator = createAutoRevalidator({
      intervalMs: 12_000,
      maxBackoffMs: 60_000,
      nowFn: () => clock,
      setTimer: (fn, ms) => {
        scheduledFn = fn;
        scheduledMs = ms;
        return 1;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      fetcher: async () => {
        calls += 1;
        if (calls === 2) {
          await new Promise((r) => {
            resolveInFlight = r;
          });
        }
      },
    });

    revalidator.start({ immediate: true });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls, 1);
    assert.equal(scheduledMs, 12_000);

    // Fire scheduled tick -> holds in-flight
    clock += 12_000;
    scheduledFn();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls, 2);
    assert.equal(revalidator.getState().inFlight, true);

    // Concurrent manual refresh coalesces onto the in-flight request instead of spawning a 3rd call
    const manualPromise = revalidator.triggerManual();
    assert.equal(calls, 2);
    resolveInFlight();
    const res = await manualPromise;
    assert.equal(res.coalesced, true);
    assert.equal(calls, 2);
    assert.equal(revalidator.getState().inFlight, false);
    revalidator.stop();
  });

  it('pauses polling in background and revalidates once on foreground return (debounced)', async () => {
    let clock = 50_000;
    let calls = 0;
    let cleared = 0;

    const revalidator = createAutoRevalidator({
      intervalMs: 12_000,
      minFocusGapMs: 3_000,
      nowFn: () => clock,
      setTimer: () => 99,
      clearTimer: () => {
        cleared += 1;
      },
      fetcher: async () => {
        calls += 1;
      },
    });

    revalidator.start({ immediate: true });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls, 1);

    // Backgrounding clears timer
    revalidator.setForeground(false);
    assert.equal(revalidator.getState().hasTimer, false);
    assert.ok(cleared >= 1);

    // Returning within 1s is debounced (no burst fetch)
    clock += 1_000;
    revalidator.setForeground(true);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls, 1);
    assert.equal(revalidator.getState().hasTimer, true);

    // Returning after >3s triggers one silent revalidation
    revalidator.setForeground(false);
    clock += 5_000;
    revalidator.setForeground(true);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls, 2);
    revalidator.stop();
  });

  it('backs off exponentially on silent errors and resets on recovery or manual refresh', async () => {
    let clock = 100_000;
    let shouldFail = true;
    let scheduledMs = null;
    let scheduledFn = null;

    const revalidator = createAutoRevalidator({
      intervalMs: 12_000,
      maxBackoffMs: 60_000,
      nowFn: () => clock,
      setTimer: (fn, ms) => {
        scheduledFn = fn;
        scheduledMs = ms;
        return 1;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      fetcher: async () => {
        if (shouldFail) throw new Error('Offline');
      },
    });

    revalidator.start({ immediate: true });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(revalidator.getState().consecutiveFailures, 1);
    assert.equal(scheduledMs, 24_000);

    scheduledFn();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(revalidator.getState().consecutiveFailures, 2);
    assert.equal(scheduledMs, 48_000);

    scheduledFn();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(revalidator.getState().consecutiveFailures, 3);
    assert.equal(scheduledMs, 60_000); // capped

    // Manual refresh when still failing rejects cleanly so UI settles spinner & shows alert
    await assert.rejects(() => revalidator.triggerManual(), /Offline/);

    // Recovery resets backoff to 12s
    shouldFail = false;
    await revalidator.triggerManual();
    assert.equal(revalidator.getState().consecutiveFailures, 0);
    assert.equal(scheduledMs, 12_000);
    revalidator.stop();
  });
});
