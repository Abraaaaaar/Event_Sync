import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionProbe, restoreAfterRefusal } from '../src/services/guestRecovery.js';

const session = { token: 'guest', event: { id: 'event' }, member: { uploads_muted: true } };

it('refreshes a muted guest without the screen and bounds repeated probes', async () => {
  let time = 0, calls = 0;
  const probe = createSessionProbe(async () => {
    calls++;
    return { ...session, member: { uploads_muted: time === 0 } };
  }, () => time);
  const check = () => probe(session, false, () => true);
  assert.equal((await check()).member.uploads_muted, true);
  time = 10000;
  await check();
  assert.equal(calls, 1);
  time = 30000;
  assert.equal((await check()).member.uploads_muted, false);
  assert.equal(calls, 2);
});

it('discards a foreground response after leaving and skips ordinary unmuted polls', async () => {
  let calls = 0;
  const probe = createSessionProbe(async () => { calls++; return session; });
  const open = { ...session, member: { uploads_muted: false } };
  assert.equal(await probe(open, false, () => true), open);
  assert.equal(await probe(open, true, () => false), null);
  assert.equal(calls, 1);
});

it('refusing a decline never starts sync before consent', async () => {
  const calls = [];
  const engine = { unhaltEvent: id => calls.push(id) };
  const start = () => calls.push('started');
  await restoreAfterRefusal(session, false, engine, start);
  assert.deepEqual(calls, ['event']);
  await restoreAfterRefusal(session, true, engine, start);
  assert.deepEqual(calls, ['event', 'event', 'started']);
});
