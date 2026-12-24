import { OAuth2Client } from 'google-auth-library';
import { randomBytes, createHash } from 'node:crypto';

const failure = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
const invalid = () => failure(401, 'INVALID_GOOGLE_TOKEN', 'Google sign-in failed. Please try again.');
const limited = () => failure(429, 'AUTH_LIMIT', 'Please wait before trying again.');
const unavailable = () => failure(502, 'AUTH_UNAVAILABLE', 'Google sign-in unavailable.');
const digest = value => createHash('sha256').update(value).digest('hex');

export function createHostAuth(config, client = new OAuth2Client(), clock = Date.now) {

  let windowEnd = 0;
  let attempts = 0;
  async function exchange(body) {
    const audience = config.googleWebClientId;
    if (!audience) throw unavailable();
    const idToken = body?.idToken;
    if (typeof idToken !== 'string' || !idToken || idToken.length > 8192) throw invalid();
    const now = clock();
    if (now >= windowEnd) {
      windowEnd = now + 60000;
      attempts = 0;
    }
    if (++attempts > 300) throw limited();
    let claims;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience });
      claims = ticket.getPayload();
    } catch { throw invalid(); }
    if (!claims || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) ||
        claims.aud !== audience || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now ||
        typeof claims.sub !== 'string' || !claims.sub.trim() || claims.email_verified !== true ||
        typeof claims.email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(claims.email)) throw invalid();

    // Namespace the immutable Google subject in the existing UUID column (UUIDv8).
    const hex = digest('eventsync:google:' + claims.sub);
    const id = [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16),
      'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
    const email = claims.email.toLowerCase();
    const displayName = typeof claims.name === 'string' ? claims.name.trim().slice(0, 100) : '';
    return { id, email, displayName };
  }
  const expired = () => failure(401, 'HOST_SESSION_EXPIRED', 'Sign in with Google again.');
  function credentials(now, deadline) {
    const token = 'hs_' + randomBytes(32).toString('base64url');
    const refreshToken = 'hr_' + randomBytes(32).toString('base64url');
    const expiresAt = Math.min(now + 3600000, deadline);
    const fields = {
      access_hash: digest(token), refresh_hash: digest(refreshToken),
      access_until: expiresAt,
    };
    return { fields, response: { token, refreshToken, expiresAt, refreshExpiresAt: deadline } };
  }
  function refreshHash(token) {
    if (typeof token !== 'string' || !/^hr_[a-zA-Z0-9_-]{43}$/.test(token)) throw expired();
    return digest(token);
  }
  return {
    exchange,
    async issue(host, repo) {
      const now = clock();
      const deadline = now + 90 * 86400000;
      const pair = credentials(now, deadline);
      await repo.addHostSession({ ...pair.fields, host_id: host.id, refresh_until: deadline }, now);
      return { host, ...pair.response };
    },
    async lookup(token, repo) {
      const session = await repo.hostAccess(digest(token), clock());
      if (!session) throw expired();
      return { sub: session.host_id, role: 'host' };
    },
    async renew(token, repo) {
      const hash = refreshHash(token);
      const now = clock();
      const current = await repo.hostRefresh(hash, now);
      if (!current?.host) throw expired();
      const pair = credentials(now, Number(current.refresh_until));
      if (!await repo.rotateHostSession(hash, pair.fields, clock())) throw expired();
      return { host: current.host, ...pair.response };
    },
    async revoke(token, repo) {
      const refresh = token?.startsWith('hr_');
      if (!refresh && !token?.startsWith('hs_')) throw expired();
      await repo.removeHostSession(refresh ? 'refresh_hash' : 'access_hash',
        refresh ? refreshHash(token) : digest(token));
    },
  };
}
