import { it } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { createSupabaseRepository } from '../src/repositories/supabaseRepository.js';
import { createStorageService } from '../src/services/storageService.js';
import { reconcileMedia } from '../src/services/reconcileMedia.js';

const env = {
  NODE_ENV: 'production', AUTH_SECRET: 'x'.repeat(40), PUBLIC_API_BASE_URL: 'https://api.example.test',
  DATABASE_MODE: 'supabase', SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_' + 'a'.repeat(30), SUPABASE_SERVICE_ROLE_KEY: '',
  STORAGE_MODE: 'r2', R2_ACCOUNT_ID: 'a'.repeat(32), R2_ACCESS_KEY_ID: 'a'.repeat(32),
  R2_SECRET_ACCESS_KEY: 'b'.repeat(64), R2_BUCKET_NAME: 'test-media', R2_REGION: 'auto',
  ALLOW_LOCAL_PERSISTENCE: '',
};
const config = getConfig(env);
const legacy = 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from('{"role":"service_role"}').toString('base64url') + '.mock';
const repository = () => createSupabaseRepository(config.supabase);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

it('checks session readiness and rotates only a matching unexpired Supabase row', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: new URL(url), options });
    return json(calls.length === 3 ? [{ host_id: 'owner' }] : []);
  });
  const repo = repository();
  await repo.checkReady(undefined, true);
  assert.equal(calls[1].url.pathname, '/rest/v1/host_sessions');
  const fields = { refresh_hash: 'new', access_hash: 'next', access_until: 50 };
  assert.equal(await repo.rotateHostSession('old', fields, 20), true);
  assert.equal(await repo.rotateHostSession('old', fields, 20), false);
  assert.equal(calls[2].options.method, 'PATCH');
  assert.equal(calls[2].url.searchParams.get('refresh_hash'), 'eq.old');
  assert.equal(calls[2].url.searchParams.get('refresh_until'), 'gt.20');
  assert.deepEqual(JSON.parse(calls[2].options.body), fields);
});

it('fails closed on unsupported modes, incomplete cloud settings and production defaults', () => {
  for (const overrides of [
    { DATABASE_MODE: 'typo' }, { STORAGE_MODE: 'typo' }, { DATABASE_MODE: '' },
    { STORAGE_MODE: 'local' }, { AUTH_SECRET: '' }, { PUBLIC_API_BASE_URL: 'http://example.test' },
    { SUPABASE_URL: 'http://example.test' }, { SUPABASE_SECRET_KEY: 'sb_publishable_test' },
    { SUPABASE_SERVICE_ROLE_KEY: legacy }, { R2_ACCOUNT_ID: '' }, { R2_ACCESS_KEY_ID: '' },
    { R2_SECRET_ACCESS_KEY: '' }, { R2_BUCKET_NAME: '' }, { PRESIGN_EXPIRES_SECONDS: '0' },
  ]) assert.throws(() => getConfig({ ...env, ...overrides }), /configuration/);
});

it('sends modern secret keys only in apikey and preserves legacy role JWT support', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(options);
    return json([]);
  });
  await repository().checkReady();
  const old = getConfig({ ...env, SUPABASE_SECRET_KEY: '', SUPABASE_SERVICE_ROLE_KEY: legacy });
  await createSupabaseRepository(old.supabase).checkReady();
  assert.equal(calls[0].headers.apikey, env.SUPABASE_SECRET_KEY);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[0].redirect, 'error');
  assert.equal(calls[1].headers.Authorization, 'Bearer ' + legacy);
});

it('maps policy and quota errors without disclosing database details', async t => {
  const responses = [
    json({ code: 'P0001', message: 'MEMBER_UPLOAD_MUTED' }, 400),
    json({ code: '23514', message: 'events_storage_quota_cap private' }, 400),
    json({ message: 'private' }, 500),
    new Response('private', { status: 502 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (const [code, statusCode] of [['MEMBER_UPLOAD_MUTED',403], ['EVENT_QUOTA_EXCEEDED',413],
    ['DATABASE_UNAVAILABLE',503], ['DATABASE_UNAVAILABLE',503]]) {
    await assert.rejects(repository().getEventById('id'), e =>
      e.statusCode === statusCode && e.code === code && !e.message.includes('private'));
  }
});

it('uses one transactional command per leave or host moderation action', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([new URL(url).pathname, JSON.parse(opts.body)]);
    return json({ member: { id: 'm' } });
  });
  await repository().leaveEvent({ eventId:'e', memberId:'m', sessionVersion:3 });
  await repository().moderateMember({ eventId:'e', memberId:'m', action:'ban', hostId:'h' });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([path]) => path === '/rest/v1/rpc/change_membership'));
  assert.equal(calls[0][1].p_version, 3);
  assert.equal(calls[1][1].p_host, 'h');
});

it('never returns a stale pending record on a lost confirmation race', async t => {
  const pending = [{ upload_status:'presigned' }];
  const responses = [pending, [], [{ upload_status:'cancelled' }], pending, [], [{ upload_status:'completed' }]];
  t.mock.method(globalThis, 'fetch', async () => json(responses.shift()));
  await assert.rejects(repository().confirmMediaAsset('a'), { code: 'INVALID_STATE_TRANSITION' });
  assert.equal((await repository().confirmMediaAsset('b')).upload_status, 'completed');
});

it('pages through capped member, preview, album, cover and export results with deterministic ordering', async t => {
  const orders = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams: q } = new URL(url);
    if (pathname.endsWith('/events')) return json([{ id:'e' }]);
    orders.push(q.get('order'));
    const offset = Number(q.get('offset'));
    return json(offset < 2 ? [{ id:String(offset), pending_queue_count:1 }] : []);
  });
  const repo = repository();
  assert.equal((await repo.listEventMembers('e')).length, 2);
  const summary = await repo.getEndPreview('e');
  assert.equal(summary.reportedPendingItems, 2);
  assert.equal(summary.inFlightPresigned, 2);
  const albums = await repo.listEventAlbums('e');
  assert.deepEqual(albums.map(a => a.approved_count), [2,2]);
  assert.equal((await repo.listEventMedia('e')).length, 2);
  assert.ok(orders.every(order => order.endsWith('id.asc')));
});

it('distinguishes absent R2 objects from errors and checks delete responses', async t => {
  const store = createStorageService(config);
  const calls = [];
  const codes = [200,404,403,204,404,500];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([new URL(url), opts.method]);
    return new Response(null, { status: codes.shift(), headers: { 'content-length':'42' } });
  });
  assert.deepEqual(await store.headObject('a b'), { exists:true, sizeBytes:42 });
  assert.equal((await store.headObject('a b')).exists, false);
  await assert.rejects(store.headObject('a b'), /403/);
  await store.deleteObject('a b');
  await store.deleteObject('a b');
  await assert.rejects(store.deleteObject('a b'), /500/);
  assert.deepEqual(calls.map(c => c[1]), ['HEAD','HEAD','HEAD','DELETE','DELETE','DELETE']);
  assert.ok(calls.every(([u]) => u.pathname === '/test-media/a%20b' && u.searchParams.has('X-Amz-Signature')));
});

it('checks both dependencies, caches readiness and reports failure without provider details', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    requests.push(opts.method);
    if (opts.method === 'HEAD') return new Response(null, { status: 200 });
    return requests.length > 2 ? json({ message: 'private' }, 403) : json([]);
  });
  async function ready(app) {
    const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    await app({ url:'/ready', method:'GET' }, res);
    return [res.status, res.body.status];
  }
  const app = createApp({ config });
  assert.deepEqual(await ready(app), [200,'ready']);
  await ready(app);
  assert.equal(requests.length, 2);
  assert.deepEqual(await ready(createApp({ config })), [503,'unavailable']);
});

it('reconciliation defaults to dry run and retains failed or restored records', async () => {
  const rows = ['good','bad','restored'].map(id => ({ id, event_id:'e', storage_key:'events/e/originals/'+id+'_image',
    moderation_status:'withdrawn', cleanup_due_at:'2020-01-01T00:00:00Z' }));
  const ack = [], deletes = [];
  const repo = {
    dueRemovals: async () => rows,
    getMediaAssetById: async id => id === 'restored' ? null : rows.find(r => r.id === id),
    markRemoved: async row => ack.push(row.id),
  };
  const store = { async deleteObject(key) { deletes.push(key); if (key.includes('bad')) throw Error(); } };
  await reconcileMedia(repo, store);
  assert.equal(deletes.length, 0);
  assert.deepEqual(await reconcileMedia(repo, store, { apply:true }), { due:3, removed:1, failed:2 });
  assert.deepEqual(ack, ['good']);
  assert.equal(deletes.length, 2);
});

it('rejects a stale rejoin if moderation changed the membership', async t => {
  const calls = [];
  const data = [[{ id: 'e' }], [{ id:'m', status:'left', session_version:3 }], [], []];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url));
    return json(data.shift());
  });
  await assert.rejects(repository().joinEvent({ eventId:'e', deviceInstallId:'device' }), { code:'SESSION_REVOKED' });
  assert.equal(calls[2].searchParams.get('status'), 'eq.left');
  assert.equal(calls[2].searchParams.get('session_version'), 'eq.3');
});

it('fails readiness when the private R2 marker is absent', async t => {
  t.mock.method(globalThis, 'fetch', async (url, opts) =>
    opts.method === 'HEAD' ? new Response(null, { status:404 }) : json([]));
  const res = { writeHead(status) { this.status = status; }, end() {} };
  await createApp({ config })({ url:'/ready', method:'GET' }, res);
  assert.equal(res.status, 503);
});
