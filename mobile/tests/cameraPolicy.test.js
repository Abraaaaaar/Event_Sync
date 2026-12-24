import { it } from 'node:test';
import assert from 'node:assert/strict';
import { cameraCandidate, cameraPages } from '../src/services/cameraPolicy.js';

it('ignores recent edits to old images and skips unknown capture times and screenshots', () => {
  const start = Date.now();
  const select = patch => cameraCandidate({
    creationTime: start, modificationTime: start, filename: 'IMG.HEIC', mediaType: 'photo', ...patch,
  }, start, start + 1000);
  assert.equal(select({ creationTime: start - 100 }), null);
  assert.equal(select({ creationTime: 0 }), null);
  assert.equal(select({ creationTime: start + 1001 }), null);
  assert.equal(select({ filename: 'Screenshot_123.png' }), null);
  assert.equal(select({}).mime, 'image/heic');
  assert.equal(select({ mediaType: 'video', filename: 'vid.MOV' }).mime, 'video/quicktime');
});

it('walks 125 items across pages', async () => {
  const items = Array.from({ length: 125 }, (_, i) => i);
  const found = [];
  for await (const page of cameraPages(async cursor => {
    const offset = Number(cursor || 0);
    return { assets: items.slice(offset, offset + 60), endCursor: String(offset + 60), hasNextPage: offset + 60 < items.length };
  })) found.push(...page);
  assert.deepEqual(found, items);
});
