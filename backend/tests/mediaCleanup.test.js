import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createMediaCleanup } from '../src/services/mediaCleanup.js';

for (const recover of [true, false]) {
  it(recover ? 'retries only failed deletions until success' : 'bounds repeated deletion failures and reports exhaustion', async () => {
    const jobs = [], calls = [], reports = [];
    const remove = createMediaCleanup({
      async deleteObject(key) {
        calls.push(key);
        if (key === 'bad' && (!recover || calls.length === 2)) throw Error('offline');
      },
    }, (fn, ms) => jobs.push({ fn, ms }), message => reports.push(message));
    assert.equal(await remove(['ok', 'bad', 'bad']), 1);
    const delays = [];
    while (jobs.length && delays.length < 5) {
      const job = jobs.shift();
      delays.push(job.ms);
      await job.fn();
    }
    assert.deepEqual(delays, recover ? [5000] : [5000, 30000, 120000]);
    assert.deepEqual(calls, ['ok', 'bad', ...delays.map(() => 'bad')]);
    assert.equal(reports.length, recover ? 1 : 2);
  });
}
