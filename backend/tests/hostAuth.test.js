import { createLocalRepository } from '../src/repositories/localRepository.js';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostAuth } from '../src/services/hostAuth.js';
import { createAuthService } from '../src/services/authService.js';
import { OAuth2Client } from 'google-auth-library';
import { generateKeyPairSync, sign, createHmac } from 'node:crypto';

test('legacy signed host tokens are retired while guest sessions still work', () => {
  const auth = createAuthService('test-key');
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = encode({ alg: 'HS256', typ: 'JWT' }) + '.' +
    encode({ sub: 'legacy', role: 'host', exp: Math.floor(Date.now() / 1000) + 600 });
  const sig = createHmac('sha256', 'test-key').update(input).digest('base64url');
  assert.throws(() => auth.verifyToken(input + '.' + sig), /Sign in with Google/);
  assert.equal(auth.verifyToken(auth.signGuestToken({ id: 'guest' }, { id: 'event' })).role, 'guest');
});

const config = { googleWebClientId: 'web-client' };
const body = { idToken: 'token', email: 'untrusted@example.org', displayName: 'ignored' };
const claims = {
  iss: 'accounts.google.com', aud: 'web-client', sub: '12345', email_verified: true,
  email: 'OWNER@example.org', name: 'Owner', exp: Date.now() / 1000 + 300,
};
function provider(overrides) {
  return { async verifyIdToken(options) {
    assert.deepEqual(options, { idToken: body.idToken, audience: config.googleWebClientId });
    return { getPayload: () => ({ ...claims, ...overrides }) };
  } };
}

test('host identity follows Google subject, ignoring supplied profile fields', async () => {
  const first = await createHostAuth(config, provider()).exchange(body);
  assert.equal(first.email, 'owner@example.org');
  assert.equal(first.displayName, 'Owner');
  assert.equal(first.id, (await createHostAuth(config, provider({ email: 'new@example.org' })).exchange(body)).id);
  assert.notEqual(first.id, (await createHostAuth(config, provider({ sub: '999' })).exchange(body)).id);
});

test('rejects unverifiable, expired, wrong audience and incomplete Google claims', async () => {
  for (const patch of [{ iss: 'other' }, { aud: 'other' }, { exp: 1 }, { email_verified: false },
    { sub: '' }, { email: '' }]) {
    await assert.rejects(createHostAuth(config, provider(patch)).exchange(body), { statusCode: 401 });
  }
  await assert.rejects(createHostAuth({}).exchange(body), { statusCode: 502 });
  const failed = { verifyIdToken: async () => { throw new Error('provider detail'); } };
  await assert.rejects(createHostAuth(config, failed).exchange(body), { code: 'INVALID_GOOGLE_TOKEN' });
});

test('disk sessions survive restart, rotate once, expire and revoke independently', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'host-sessions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db.json');
  let now = 100;
  const auth = createHostAuth(config, provider(), () => now);
  const repo = createLocalRepository(path);
  const host = await repo.upsertHost({ email: 'test@example.org' });
  const session = await auth.issue(host, repo);
  const disk = readFileSync(path, 'utf8');
  assert.ok(!disk.includes(session.token) && !disk.includes(session.refreshToken));
  const restarted = createHostAuth(config, provider(), () => now);
  const restored = createLocalRepository(path);
  assert.equal((await restarted.lookup(session.token, restored)).sub, host.id);
  now += 3600000;
  await assert.rejects(restarted.lookup(session.token, restored), { statusCode: 401 });
  const results = await Promise.allSettled([1, 2].map(() => restarted.renew(session.refreshToken, restored)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const next = results.find(r => r.status === 'fulfilled').value;
  assert.equal(next.refreshExpiresAt, session.refreshExpiresAt);
  assert.notEqual(next.refreshToken, session.refreshToken);
  await assert.rejects(restarted.renew(session.refreshToken, restored), { statusCode: 401 });
  const other = await restarted.issue(host, restored);
  await restarted.revoke(next.refreshToken, restored);
  await assert.rejects(restarted.lookup(next.token, restored), { statusCode: 401 });
  await assert.rejects(restarted.renew(next.refreshToken, restored), { statusCode: 401 });
  assert.equal((await restarted.lookup(other.token, restored)).sub, host.id);
  now = other.refreshExpiresAt;
  await assert.rejects(restarted.renew(other.refreshToken, restored), { statusCode: 401 });
});

test('Google library validates an offline signed ID token using a fixture public key', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const client = new OAuth2Client();
  client.getFederatedSignonCertsAsync = async () => ({
    certs: { fixture: publicKey.export({ format: 'pem', type: 'spki' }) },
  });
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const header = encode({ alg: 'RS256', kid: 'fixture' });
  const payload = encode({ ...claims, iat: Math.floor(Date.now() / 1000), exp: Math.floor(claims.exp) });
  const input = header + '.' + payload;
  const idToken = input + '.' + sign('sha256', Buffer.from(input), privateKey).toString('base64url');
  const auth = createHostAuth(config, client);
  assert.equal((await auth.exchange({ idToken })).email, 'owner@example.org');
  await assert.rejects(createHostAuth({ googleWebClientId: 'another-client' }, client).exchange({ idToken }),
    { statusCode: 401 });
});
