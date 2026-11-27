import { timingSafeEqual } from 'node:crypto';

export function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) {
    // Tetap jalankan timingSafeEqual pada buffer berukuran sama untuk mencegah timing leak panjang
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function extractRequestHost(req, trustProxy) {
  const rawHost =
    trustProxy && req.headers['x-forwarded-host']
      ? String(req.headers['x-forwarded-host']).split(',')[0]
      : req.headers.host;
  return String(rawHost || '').trim().toLowerCase();
}

export function createOriginGuard(runtimeConfig) {
  const allowedExtraHosts = new Set();
  if (runtimeConfig.panelPublicUrl) {
    try {
      allowedExtraHosts.add(new URL(runtimeConfig.panelPublicUrl).host.toLowerCase());
    } catch {
      // Abaikan URL publik yang tidak valid
    }
  }

  function verifyOriginSecret(req) {
    if (!runtimeConfig.panelRequireOriginSecret) {
      return { ok: true };
    }

    const expected = String(runtimeConfig.panelOriginSecret || '');
    const provided = req.headers['x-panel-origin-secret'];

    if (!expected || typeof provided !== 'string' || !provided || !safeTimingEqual(provided, expected)) {
      return {
        ok: false,
        status: 403,
        code: 'ORIGIN_FORBIDDEN',
        message: 'Akses ditolak: X-Panel-Origin-Secret tidak valid atau tidak ditemukan.',
      };
    }

    return { ok: true };
  }

  function verifySameOriginHeaders(req) {
    const expectedHost = extractRequestHost(req, runtimeConfig.panelTrustProxy);
    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;

    const isAllowedHost = (candidateHost) => {
      const normalized = String(candidateHost || '').trim().toLowerCase();
      if (!normalized) return false;
      if (expectedHost && normalized === expectedHost) return true;
      return allowedExtraHosts.has(normalized);
    };

    if (originHeader !== undefined) {
      const originStr = String(originHeader).trim();
      if (!originStr || originStr.toLowerCase() === 'null') {
        return {
          ok: false,
          status: 403,
          code: 'ORIGIN_FORBIDDEN',
          message: 'Header Origin tidak valid untuk permintaan mutasi.',
        };
      }
      try {
        const parsed = new URL(originStr);
        if (!isAllowedHost(parsed.host)) {
          return {
            ok: false,
            status: 403,
            code: 'ORIGIN_FORBIDDEN',
            message: 'Origin request tidak cocok dengan host panel.',
          };
        }
      } catch {
        return {
          ok: false,
          status: 403,
          code: 'ORIGIN_FORBIDDEN',
          message: 'Format header Origin tidak valid.',
        };
      }
      return { ok: true };
    }

    if (refererHeader !== undefined) {
      const refStr = String(refererHeader).trim();
      if (!refStr) {
        return {
          ok: false,
          status: 403,
          code: 'ORIGIN_FORBIDDEN',
          message: 'Header Referer kosong pada permintaan mutasi.',
        };
      }
      try {
        const parsed = new URL(refStr);
        if (!isAllowedHost(parsed.host)) {
          return {
            ok: false,
            status: 403,
            code: 'ORIGIN_FORBIDDEN',
            message: 'Referer request tidak cocok dengan host panel.',
          };
        }
      } catch {
        return {
          ok: false,
          status: 403,
          code: 'ORIGIN_FORBIDDEN',
          message: 'Format header Referer tidak valid.',
        };
      }
    }

    return { ok: true };
  }

  function verifyCsrf(req, session) {
    if (!session || !session.csrfToken) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Sesi panel tidak aktif. Silakan login terlebih dahulu.',
      };
    }

    const sameOriginCheck = verifySameOriginHeaders(req);
    if (!sameOriginCheck.ok) {
      return sameOriginCheck;
    }

    const csrfHeader = req.headers['x-csrf-token'];
    if (
      typeof csrfHeader !== 'string' ||
      !csrfHeader.trim() ||
      !safeTimingEqual(csrfHeader.trim(), session.csrfToken)
    ) {
      return {
        ok: false,
        status: 403,
        code: 'CSRF_INVALID',
        message: 'Token CSRF tidak valid atau tidak disertakan pada header X-CSRF-Token.',
      };
    }

    return { ok: true };
  }

  return {
    verifyOriginSecret,
    verifySameOriginHeaders,
    verifyCsrf,
  };
}
