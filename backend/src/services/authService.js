import crypto from 'node:crypto';

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * Standard HS256 JWT signer & verifier using Node built-in crypto.
 * Supports both authenticated Host tokens and event-scoped Guest tokens.
 */
export function createAuthService(secret) {
  function signToken(payload, expiresInSeconds = 86400 * 7) {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const claims = {
      ...payload,
      iat: now,
      exp: now + expiresInSeconds,
    };
    const encodedHeader = base64UrlEncode(JSON.stringify(header));
    const encodedPayload = base64UrlEncode(JSON.stringify(claims));
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = crypto
      .createHmac('sha256', secret)
      .update(signingInput)
      .digest();
    return `${signingInput}.${base64UrlEncode(signature)}`;
  }

  function verifyToken(token) {
    if (!token || typeof token !== 'string') {
      throw new Error('Missing authorization token');
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Malformed token');
    }
    const [encodedHeader, encodedPayload, encodedSig] = parts;
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', secret).update(signingInput).digest()
    );
    const actualBuf = Buffer.from(encodedSig);
    const expectedBuf = Buffer.from(expectedSig);
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      throw new Error('Invalid token signature');
    }
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp === 'number' && payload.exp < now) {
      throw new Error('Token expired');
    }
    return payload;
  }

  function extractBearer(authHeader) {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    return authHeader.slice(7).trim();
  }

  return {
    signHostToken(host) {
      return signToken({ sub: host.id, email: host.email, role: 'host' }, 86400 * 14);
    },
    signGuestToken(member, event, album = null) {
      return signToken(
        {
          sub: member.id,
          eventId: event.id,
          albumId: album?.id || member.album_id || null,
          displayName: member.display_name,
          sv: Number(member.session_version || 1),
          role: 'guest',
        },
        86400 * 3
      );
    },
    verifyToken,
    extractBearer,
  };
}
