import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createStorageService } from '../src/services/storageService.js';
import { createLocalRepository } from '../src/repositories/localRepository.js';
import { exportOriginals } from '../src/services/zipExporter.js';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventsync-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

it('preserves an unreadable database instead of silently starting over', t => {
  const file = path.join(scratch(t), 'db.json');
  fs.writeFileSync(file, '{incomplete');
  assert.throws(() => createLocalRepository(file), /Cannot load/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{incomplete');
});

it('keeps the previous file if a replacement exceeds the byte limit', async t => {
  const store = createStorageService({ localStorageDir: scratch(t), storageMode: 'local' });
  await store.writeLocalStream('media', Readable.from(['original']));
  await assert.rejects(store.writeLocalStream('media', Readable.from(['too long']), 3), /exceeds/);
  assert.equal((await store.getLocalObject('media')).toString(), 'original');
});

const asset = { id: '1', storage_key: 'photo', original_filename: 'test.jpg', size_bytes: 5 };
it('refuses incomplete archives for absent and truncated originals', async t => {
  const dir = scratch(t);
  const store = createStorageService({ localStorageDir: dir, storageMode: 'local' });
  for (const key of ['absent', 'truncated']) {
    await assert.rejects(exportOriginals(store, [asset], key), { code: 'EXPORT_INCOMPLETE' });
    assert.equal((await store.headObject(key)).exists, false);
    await store.putLocalObject('photo', Buffer.from('tiny'));
  }
});

it('streams a cloud ZIP with accurate length from two mocked originals', async t => {
  const store = createStorageService({ storageMode: 'r2', r2: {} });
  store.presignUpload = () => 'mock-upload';
  store.presignDownload = () => 'mock-original';
  let archive;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'mock-original') return new Response('photo');
    assert.equal(url, 'mock-upload');
    const chunks = [];
    for await (const chunk of options.body) chunks.push(chunk);
    archive = Buffer.concat(chunks);
    assert.equal(archive.length, Number(options.headers['Content-Length']));
    return new Response('');
  });
  const size = await exportOriginals(store, [asset, { ...asset, id: '2' }], 'archive');
  assert.equal(archive.length, size);
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  assert.equal(archive.readUInt16LE(size - 12), 2);
});

it('saves concurrent local changes in order and supports reopening', async t => {
  const file = path.join(scratch(t), 'db.json');
  const repository = createLocalRepository(file);
  const create = n => repository.upsertHost({ email: 'h' + n + '@example.test' });
  const first = await create(1);
  await Promise.all(Array.from({ length: 25 }, (_, i) => create(i + 2)));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hosts.length, 26);
  const restored = createLocalRepository(file);
  assert.equal((await restored.upsertHost({ email: first.email })).id, first.id);
});
