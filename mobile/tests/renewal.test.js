import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenewal } from '../src/services/renewal.js';

const pair = n => ({ token: 'hs_' + n, refreshToken: 'hr_' + n, expiresAt: 10000 * n,
  refreshExpiresAt: 100000, host: { id: 'owner' } });

function fixture() {
  const data = new Map();
  const store = {
    getItemAsync: async key => data.get(key),
    setItemAsync: async (key, value) => data.set(key, value),
    deleteItemAsync: async key => data.delete(key),
  };
  return { data, make: (renew, revoke = async () => {}, expired = () => {}) =>
    createRenewal(store, 'https://staging.example.org', renew, revoke, expired, () => 6000) };
}

test('secure restore rotates credentials and logout clears them', async () => {
  const { data, make } = fixture();
  await make(assert.fail).login(pair(1));
  assert.ok(![...data.values()][0].includes('hs_'));
  let revoked;
  const app = make(async token => {
    assert.equal(token, 'hr_1');
    return pair(2);
  }, async token => { revoked = token; });
  const restored = await app.restore();
  assert.equal(restored.token, 'hs_2');
  assert.equal(restored.refreshToken, undefined);
  await app.logout();
  assert.equal(revoked, 'hr_2');
  assert.equal(data.size, 0);
  await assert.rejects(app.access(restored.token));
});

test('concurrent access and delayed rejection share one rotation', async () => {
  let calls = 0;
  const app = fixture().make(async () => { calls++; return pair(2); });
  await app.login(pair(1));
  assert.deepEqual(await Promise.all([app.access('hs_1'), app.access('hs_1', 'hs_1')]), ['hs_2', 'hs_2']);
  assert.equal(calls, 1);
});

test('network errors preserve credentials, rejection clears them', async () => {
  const { data, make } = fixture();
  await make(assert.fail).login(pair(1));
  await assert.rejects(make(async () => { throw new Error('offline'); }).restore());
  assert.equal(data.size, 1);
  assert.equal(await make(async () => { throw Object.assign(new Error(), { status: 401 }); }).restore(), null);
  assert.equal(data.size, 0);
});
