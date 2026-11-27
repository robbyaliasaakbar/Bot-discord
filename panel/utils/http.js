export const PANEL_CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export const DEFAULT_MAX_BODY_BYTES = 128 * 1024;
export const LARGE_MAX_BODY_BYTES = 512 * 1024;

export class HttpError extends Error {
  constructor(status, code, message, details = {}, headers = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

export function applySecurityHeaders(res, { isApi = false, includeCsp = !isApi } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (includeCsp) {
    res.setHeader('Content-Security-Policy', PANEL_CSP_HEADER);
  }
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store');
  }
}

export function sendJsonOk(res, data = {}, status = 200, extraHeaders = {}) {
  if (res.writableEnded) return;
  applySecurityHeaders(res, { isApi: true, includeCsp: false });
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) {
      res.setHeader(k, v);
    }
  }
  const body = JSON.stringify({ ok: true, data });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

export function sendJsonError(
  res,
  status,
  code,
  message,
  details = {},
  extraHeaders = {}
) {
  if (res.writableEnded) return;
  applySecurityHeaders(res, { isApi: true, includeCsp: false });
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) {
      res.setHeader(k, v);
    }
  }
  const body = JSON.stringify({
    ok: false,
    error: {
      code: code || 'INTERNAL_ERROR',
      message: message || 'Terjadi kesalahan pada server panel.',
      details: details && typeof details === 'object' ? details : {},
    },
  });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

export function parseCookies(req) {
  const rawHeader = req?.headers?.cookie;
  const cookies = Object.create(null);
  if (!rawHeader || typeof rawHeader !== 'string') {
    return cookies;
  }

  for (const part of rawHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const rawValue = part.slice(eqIdx + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export function isHttpsRequest(req, { trustProxy = false, forceSecure = false } = {}) {
  if (forceSecure) return true;
  if (req?.socket?.encrypted) return true;
  if (!trustProxy) return false;
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

export function serializeCookie(
  name,
  value,
  {
    httpOnly = true,
    sameSite = 'Lax',
    path = '/',
    maxAge = undefined,
    expires = undefined,
    secure = false,
  } = {}
) {
  const parts = [`${name}=${encodeURIComponent(String(value ?? ''))}`];
  if (path) parts.push(`Path=${path}`);
  if (httpOnly) parts.push('HttpOnly');
  if (sameSite) parts.push(`SameSite=${sameSite}`);
  if (secure) parts.push('Secure');
  if (Number.isInteger(maxAge)) {
    parts.push(`Max-Age=${maxAge}`);
  }
  if (expires instanceof Date) {
    parts.push(`Expires=${expires.toUTCString()}`);
  }
  return parts.join('; ');
}

export function getClientIp(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const cfIp = String(req?.headers?.['cf-connecting-ip'] || '').trim();
    if (cfIp) return cfIp;

    const forwarded = String(req?.headers?.['x-forwarded-for'] || '')
      .split(',')[0]
      .trim();
    if (forwarded) return forwarded;
  }

  return req?.socket?.remoteAddress || '127.0.0.1';
}

export async function readJsonBody(
  req,
  { maxBytes = DEFAULT_MAX_BODY_BYTES, requireObject = true } = {}
) {
  const rawLengthHeader = req?.headers?.['content-length'];
  if (rawLengthHeader !== undefined) {
    const declaredLength = Number.parseInt(String(rawLengthHeader), 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      req.resume();
      throw new HttpError(
        413,
        'PAYLOAD_TOO_LARGE',
        `Ukuran payload melebihi batas maksimal ${Math.round(maxBytes / 1024)} KB.`,
        { maxBytes },
        { Connection: 'close' }
      );
    }
  }

  const rawText = await new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const onData = (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.off('data', onData);
        req.resume();
        fail(
          new HttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Ukuran payload melebihi batas maksimal ${Math.round(maxBytes / 1024)} KB.`,
            { maxBytes },
            { Connection: 'close' }
          )
        );
        return;
      }
      chunks.push(chunk);
    };

    req.on('data', onData);
    req.once('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.once('error', (err) => {
      fail(new HttpError(400, 'BAD_REQUEST', err?.message || 'Gagal membaca request body.'));
    });
  });

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {};
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body harus berupa JSON yang valid.');
  }

  if (requireObject && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Payload JSON harus berupa objek.');
  }

  return parsed;
}
