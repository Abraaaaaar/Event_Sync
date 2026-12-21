import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createActionDeduplicator,
  createNotificationDispatcher,
} from '../src/services/notificationThrottle.js';

describe('Guest Notification Deduplication & Rate Limiting', () => {
  it('suppresses duplicate payloads with identical state signature', async () => {
    const sent = [];
    let clock = 10_000;
    const dispatcher = createNotificationDispatcher({
      minIntervalMs: 3000,
      nowFn: () => clock,
      send: async (p) => {
        sent.push(p);
      },
    });

    const r1 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 2 });
    const r2 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 2 });
    clock += 10_000;
    const r3 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 2 });

    assert.equal(r1.status, 'sent');
    assert.equal(r2.status, 'deduped');
    assert.equal(r3.status, 'deduped');
    assert.equal(sent.length, 1);
  });

  it('coalesces rapid-fire pendingCount updates into a single trailing notification', async () => {
    const sent = [];
    let clock = 10_000;
    let scheduledFn = null;
    let scheduledMs = null;

    const dispatcher = createNotificationDispatcher({
      minIntervalMs: 3000,
      nowFn: () => clock,
      setTimer: (fn, ms) => {
        scheduledFn = fn;
        scheduledMs = ms;
        return 1;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      send: async (p) => {
        sent.push(p);
      },
    });

    await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, pendingCount: 1 });
    clock += 500;
    const t1 = await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, pendingCount: 2 });
    clock += 300;
    const t2 = await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, pendingCount: 3 });
    clock += 300;
    const t3 = await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, pendingCount: 0 });

    assert.equal(t1.status, 'throttled');
    assert.equal(t2.status, 'throttled');
    assert.equal(t3.status, 'throttled');
    assert.equal(sent.length, 1);
    assert.equal(scheduledMs, 2500);

    // Trailing flush delivers only the latest coalesced state (pendingCount = 0)
    clock += 2000;
    scheduledFn();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].pendingCount, 0);
  });

  it('delivers forced Pause/Resume transitions immediately and cancels stale queued counts', async () => {
    const sent = [];
    let clock = 10_000;
    let cleared = false;

    const dispatcher = createNotificationDispatcher({
      minIntervalMs: 3000,
      nowFn: () => clock,
      setTimer: () => 42,
      clearTimer: () => {
        cleared = true;
      },
      send: async (p) => {
        sent.push(p);
      },
    });

    await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, pendingCount: 1 });
    clock += 200;
    await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, pendingCount: 2 });
    clock += 200;
    const forced = await dispatcher.dispatch(
      { eventTitle: 'Party', syncPaused: true, pendingCount: 2 },
      { force: true }
    );

    assert.equal(forced.status, 'sent');
    assert.equal(cleared, true);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].syncPaused, true);
  });

  it('deduplicates duplicate action callbacks fired by both headless and foreground listeners', () => {
    let clock = 5000;
    const dedup = createActionDeduplicator({ windowMs: 800, nowFn: () => clock });

    assert.equal(dedup.shouldProcess('eventsync_resume', 'notif-1:1700000'), true);
    assert.equal(dedup.shouldProcess('eventsync_resume', 'notif-1:1700000'), false);
    clock += 1000;
    // Same responseKey is still suppressed even after windowMs
    assert.equal(dedup.shouldProcess('eventsync_resume', 'notif-1:1700000'), false);
    // New tap with new responseKey succeeds
    assert.equal(dedup.shouldProcess('eventsync_resume', 'notif-1:1700005'), true);
  });
});
