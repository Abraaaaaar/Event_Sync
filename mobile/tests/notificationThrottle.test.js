import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createActionDeduplicator,
  createNotificationDispatcher,
} from '../src/services/notificationThrottle.js';

describe('Guest Notification Deduplication, Silent Uploads & Rate Limiting', () => {
  it('suppresses per-upload pendingCount changes so photo uploads stay completely silent', async () => {
    const sent = [];
    let clock = 10_000;
    const dispatcher = createNotificationDispatcher({
      minIntervalMs: 3000,
      nowFn: () => clock,
      send: async (p) => {
        sent.push(p);
      },
    });

    // Initial session notification
    const r0 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 0 });
    // Photo uploads enqueue & finish over time -> all suppressed because mode did not change
    clock += 4000;
    const r1 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 1 });
    clock += 4000;
    const r2 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 3 });
    clock += 4000;
    const r3 = await dispatcher.dispatch({ eventTitle: 'Wedding', syncPaused: false, pendingCount: 0 });

    assert.equal(r0.status, 'sent');
    assert.equal(r1.status, 'deduped');
    assert.equal(r2.status, 'deduped');
    assert.equal(r3.status, 'deduped');
    assert.equal(sent.length, 1);
  });

  it('coalesces rapid-fire non-forced status transitions into a single trailing notification', async () => {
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

    await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, statusText: 's1' });
    clock += 500;
    const t1 = await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, statusText: 's2' });
    clock += 300;
    const t2 = await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, statusText: 's3' });

    assert.equal(t1.status, 'throttled');
    assert.equal(t2.status, 'throttled');
    assert.equal(sent.length, 1);
    assert.equal(scheduledMs, 2500);

    clock += 2000;
    scheduledFn();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].statusText, 's3');
  });

  it('delivers forced Pause/Resume transitions immediately and cancels stale queued updates', async () => {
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

    await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, statusText: 'a' });
    clock += 200;
    await dispatcher.dispatch({ eventTitle: 'Party', syncPaused: false, statusText: 'b' });
    clock += 200;
    const forced = await dispatcher.dispatch(
      { eventTitle: 'Party', syncPaused: true },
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
    assert.equal(dedup.shouldProcess('eventsync_resume', 'notif-1:1700000'), false);
    assert.equal(dedup.shouldProcess('eventsync_resume', 'notif-1:1700005'), true);
  });
});
