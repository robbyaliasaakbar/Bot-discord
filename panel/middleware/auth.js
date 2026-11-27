import { createHmac, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import {
  getClientIp,
  isHttpsRequest,
  parseCookies,
  serializeCookie,
} from '../utils/http.js';
import { safeTimingEqual } from './originGuard.js';

const scryptAsync = promisify(scryptCallback);

export const SESSION_COOKIE_NAME = 'aisyah_panel_session';
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SCRYPT_HASH_RE = /^scrypt:([a-f0-9]{16,128}):([a-f0-9]{64,256})$/i;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function isValidScryptHash(storedHash) {
  return typeof storedHash === 'string' && SCRYPT_HASH_RE.test(storedHash.trim());
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || !password) {
    throw new Error('Password tidak boleh kosong.');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt:${salt}:${Buffer.from(derived).toString('hex')}`;
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || !password) return false;
  if (!isValidScryptHash(storedHash)) return false;

  const match = storedHash.trim().match(SCRYPT_HASH_RE);
  if (!match) return false;
  const [, salt, expectedHex] = match;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (expectedBuf.length === 0) return false;

  const derived = await scryptAsync(password, salt, expectedBuf.length, SCRYPT_PARAMS);
  const actualBuf = Buffer.from(derived);
  if (actualBuf.length !== expectedBuf.length) return false;
  return safeTimingEqual(actualBuf.toString('hex'), expectedBuf.toString('hex'));
}

export function decodeBase32(input) {
  const cleaned = String(input || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/=+$/, '');

  if (!cleaned) {
    throw new Error('Secret TOTP Base32 kosong.');
  }

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) {
      throw new Error('Secret TOTP mengandung karakter di luar Base32 (A-Z, 2-7).');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }

  return Buffer.from(bytes);
}

export function generateTotpCode(
  base32Secret,
  timeMs = Date.now(),
  { stepSeconds = 30, digits = 6 } = {}
) {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, '0');
}

export function verifyTotpCode(
  base32Secret,
  code,
  { now = Date.now(), stepSeconds = 30, window = 1, digits = 6 } = {}
) {
  const cleanCode = String(code ?? '').trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    return false;
  }

  for (let delta = -window; delta <= window; delta++) {
    const candidate = generateTotpCode(base32Secret, now + delta * stepSeconds * 1000, {
      stepSeconds,
      digits,
    });
    if (safeTimingEqual(cleanCode, candidate)) {
      return true;
    }
  }
  return false;
}

function encodeBase64Url(input) {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function decodeBase64Url(input) {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function createAuthService(
  runtimeConfig,
  {
    maxLoginFailures = 5,
    rateLimitWindowMs = 15 * 60 * 1000,
    maxTrackedIps = 1000,
    maxRevokedJtis = 2000,
    nowFn = () => Date.now(),
  } = {}
) {
  const loginFailuresByIp = new Map();
  const revokedJtis = new Map();

  function pruneRevokedJtis(nowSec) {
    for (const [jti, expSec] of revokedJtis.entries()) {
      if (expSec <= nowSec) {
        revokedJtis.delete(jti);
      }
    }
    while (revokedJtis.size >= maxRevokedJtis) {
      const oldestKey = revokedJtis.keys().next().value;
      if (!oldestKey) break;
      revokedJtis.delete(oldestKey);
    }
  }

  function revokeJti(jti, expSec) {
    if (!jti) return;
    const nowSec = Math.floor(nowFn() / 1000);
    pruneRevokedJtis(nowSec);
    revokedJtis.set(jti, Number(expSec) || nowSec + 3600);
  }

  function pruneRateLimiter(now) {
    for (const [ip, rec] of loginFailuresByIp.entries()) {
      const expiredWindow = now - rec.firstFailAt >= rateLimitWindowMs;
      const expiredBlock = !rec.blockedUntil || now >= rec.blockedUntil;
      if (expiredWindow && expiredBlock) {
        loginFailuresByIp.delete(ip);
      }
    }
    while (loginFailuresByIp.size >= maxTrackedIps) {
      const oldestIp = loginFailuresByIp.keys().next().value;
      if (!oldestIp) break;
      loginFailuresByIp.delete(oldestIp);
    }
  }

  function checkRateLimit(ip, now = nowFn()) {
    const rec = loginFailuresByIp.get(ip);
    if (!rec) return { allowed: true };

    if (rec.blockedUntil && now < rec.blockedUntil) {
      const retryAfterSeconds = Math.max(1, Math.ceil((rec.blockedUntil - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
      };
    }

    if (now - rec.firstFailAt >= rateLimitWindowMs) {
      loginFailuresByIp.delete(ip);
    }
    return { allowed: true };
  }

  function recordLoginFailure(ip, now = nowFn()) {
    pruneRateLimiter(now);
    const existing = loginFailuresByIp.get(ip);
    if (!existing || now - existing.firstFailAt >= rateLimitWindowMs) {
      const blockedUntil = maxLoginFailures <= 1 ? now + rateLimitWindowMs : 0;
      loginFailuresByIp.set(ip, {
        count: 1,
        firstFailAt: now,
        blockedUntil,
      });
      return;
    }

    existing.count += 1;
    if (existing.count >= maxLoginFailures) {
      existing.blockedUntil = now + rateLimitWindowMs;
    }
    // Refresh posisi LRU
    loginFailuresByIp.delete(ip);
    loginFailuresByIp.set(ip, existing);
  }

  function clearLoginFailures(ip) {
    loginFailuresByIp.delete(ip);
  }

  function isAuthConfigured() {
    return Boolean(
      isValidScryptHash(runtimeConfig.panelPasswordHash) &&
        String(runtimeConfig.panelSessionSecret || '').trim()
    );
  }

  function isTotpRequired() {
    return Boolean(String(runtimeConfig.panelTotpSecret || '').trim());
  }

  function signSessionPayload(payload) {
    const secret = String(runtimeConfig.panelSessionSecret || '').trim();
    if (!secret) {
      throw new Error('PANEL_SESSION_SECRET belum dikonfigurasi.');
    }
    const encodedPayload = encodeBase64Url(JSON.stringify(payload));
    const sig = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
    return `${encodedPayload}.${sig}`;
  }

  function createSessionRecord({ sub = 'admin', role = 'super_admin', authMethod = 'local' } = {}) {
    const nowSec = Math.floor(nowFn() / 1000);
    const ttlHours = Math.max(1, Number(runtimeConfig.panelSessionTtlHours) || 12);
    const ttlSeconds = ttlHours * 3600;
    const payload = {
      sub,
      role,
      authMethod,
      jti: randomBytes(16).toString('hex'),
      csrfToken: randomBytes(24).toString('hex'),
      iat: nowSec,
      exp: nowSec + ttlSeconds,
    };
    const token = signSessionPayload(payload);
    return { payload, token, ttlSeconds };
  }

  function verifySessionToken(token) {
    const secret = String(runtimeConfig.panelSessionSecret || '').trim();
    if (!secret || typeof token !== 'string' || !token) return null;

    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

    const encodedPayload = token.slice(0, dotIdx);
    const providedSig = token.slice(dotIdx + 1);
    const expectedSig = createHmac('sha256', secret).update(encodedPayload).digest('base64url');

    if (!safeTimingEqual(providedSig, expectedSig)) {
      return null;
    }

    let payload;
    try {
      payload = JSON.parse(decodeBase64Url(encodedPayload));
    } catch {
      return null;
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      !payload.jti ||
      !payload.csrfToken ||
      !payload.exp
    ) {
      return null;
    }

    const nowSec = Math.floor(nowFn() / 1000);
    if (Number(payload.exp) <= nowSec) {
      return null;
    }

    const revokedExp = revokedJtis.get(payload.jti);
    if (revokedExp !== undefined) {
      if (revokedExp <= nowSec) {
        revokedJtis.delete(payload.jti);
      } else {
        return null;
      }
    }

    return payload;
  }

  function readSessionFromRequest(req) {
    const cookies = parseCookies(req);
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    if (!rawCookie) return null;
    return verifySessionToken(rawCookie);
  }

  function buildSetSessionCookieHeader(req, token, maxAgeSeconds) {
    const secure = isHttpsRequest(req, {
      trustProxy: runtimeConfig.panelTrustProxy,
      forceSecure: runtimeConfig.panelCookieSecure,
    });
    return serializeCookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: maxAgeSeconds,
      secure,
    });
  }

  function buildClearSessionCookieHeader(req) {
    const secure = isHttpsRequest(req, {
      trustProxy: runtimeConfig.panelTrustProxy,
      forceSecure: runtimeConfig.panelCookieSecure,
    });
    return serializeCookie(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 0,
      expires: new Date(0),
      secure,
    });
  }

  function getClientIpFromRequest(req) {
    return getClientIp(req, { trustProxy: runtimeConfig.panelTrustProxy });
  }

  return {
    isAuthConfigured,
    isTotpRequired,
    hashPassword,
    verifyPassword,
    verifyTotpCode: (code) =>
      verifyTotpCode(runtimeConfig.panelTotpSecret, code, { now: nowFn() }),
    checkRateLimit,
    recordLoginFailure,
    clearLoginFailures,
    createSessionRecord,
    verifySessionToken,
    readSessionFromRequest,
    revokeJti,
    buildSetSessionCookieHeader,
    buildClearSessionCookieHeader,
    getClientIpFromRequest,
  };
}
