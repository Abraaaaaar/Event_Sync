import test from 'node:test';
import assert from 'node:assert/strict';
import { googleHostSession, hostBookmark, canManage } from '../src/services/hostSession.js';

test('saved hosts discard legacy and current credentials and require matching active identity', () => {
  const active = { token: 'credential', host: { id: 'owner' }, expiresAt: Date.now() + 60000 };
  const saved = hostBookmark(active);
  assert.equal(JSON.stringify(saved).includes('credential'), false);
  assert.equal(canManage(saved, saved), false);
  assert.equal(canManage(active, saved), true);
  assert.equal(canManage({ ...active, expiresAt: 1 }, saved), false);
  assert.equal(canManage({ ...active, host: { id: 'other' } }, saved), false);
});

test('Google sign-in requests identity only and cancellation never calls the backend', async () => {
  let signedOut = 0;
  const sdk = {
    configure: options => assert.deepEqual(options, { webClientId: 'web', offlineAccess: false }),
    hasPlayServices: async () => true,
    signIn: async () => ({ type: 'cancelled' }),
    signOut: async () => { signedOut++; },
  };
  assert.equal(await googleHostSession(sdk, 'web', assert.fail), null);
  sdk.signIn = async () => ({ type: 'success', data: { idToken: null } });
  await assert.rejects(googleHostSession(sdk, 'web', assert.fail), /Missing ID/);
  sdk.signIn = async () => ({ type: 'success', data: { idToken: 'identity' } });
  assert.equal(await googleHostSession(sdk, 'web', async token => {
    assert.equal(token, 'identity');
    return 'session';
  }), 'session');
  assert.equal(signedOut, 2);
});
