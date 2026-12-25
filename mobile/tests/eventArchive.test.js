import test from 'node:test';
import assert from 'node:assert/strict';
import { isClosedEvent } from '../src/services/eventArchive.js';

const now = Date.parse('2026-01-01T12:00:00Z');
const active = { status: 'active', ends_at: '2026-01-02T12:00:00Z' };

test('locked joins, scheduled events and missing dates do not close shortcuts', () => {
  for (const event of [{ ...active, joins_locked: true }, { status: 'scheduled' }, {}])
    assert.equal(isClosedEvent(event, now), false);
});

test('archive respects early closure and leaves pending uploads alone', () => {
  for (const fields of [{ status: 'ended' }, { status: 'archived' }, { upload_phase: 'flush' },
    { upload_phase: 'closed' }, { effective_end: new Date(now).toISOString() }])
    assert.equal(isClosedEvent(Object.freeze({ ...active, ...fields }), now), true);
});

test('cached active shortcut moves at the scheduled end', () => {
  const end = Date.parse(active.ends_at);
  assert.equal(isClosedEvent(active, end - 1), false);
  assert.equal(isClosedEvent(active, end), true);
});
