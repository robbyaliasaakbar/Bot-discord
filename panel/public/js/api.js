import {
  getCsrfToken,
  setCsrfToken,
  triggerUnauthorized,
} from './state.js';

export class ApiError extends Error {
  constructor(status, code, message, details = {}, retryAfterSeconds = null) {
    super(message || 'Permintaan API gagal.');
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'API_ERROR';
    this.details = details || {};
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function apiRequest(
  path,
  {
    method = 'GET',
    body = undefined,
    headers = {},
    skipAuthRedirect = false,
    signal = undefined,
  } = {}
) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const reqHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  if (MUTATION_METHODS.has(upperMethod)) {
    const token = getCsrfToken();
    if (token) {
      reqHeaders['X-CSRF-Token'] = token;
    }
  }

  let payload;
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, {
      method: upperMethod,
      headers: reqHeaders,
      body: payload,
      credentials: 'same-origin',
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Tidak dapat terhubung ke server panel. Periksa koneksi atau proses panel.'
    );
  }

  let parsed = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    parsed = await res.json().catch(() => null);
  } else {
    const rawText = await res.text().catch(() => '');
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok || parsed?.ok === false) {
    const errObj = parsed?.error || {};
    const retryAfterHeader = Number.parseInt(res.headers.get('retry-after') || '', 10);
    const retryAfterSeconds =
      Number.isFinite(errObj.details?.retryAfterSeconds)
        ? errObj.details.retryAfterSeconds
        : Number.isFinite(retryAfterHeader)
          ? retryAfterHeader
          : null;

    if (res.status === 401 && !skipAuthRedirect) {
      triggerUnauthorized();
    }

    throw new ApiError(
      res.status,
      errObj.code || `HTTP_${res.status}`,
      errObj.message || `Server mengembalikan status ${res.status}.`,
      errObj.details || {},
      retryAfterSeconds
    );
  }

  const data = parsed?.data !== undefined ? parsed.data : parsed;
  if (data && typeof data === 'object' && typeof data.csrfToken === 'string' && data.csrfToken) {
    setCsrfToken(data.csrfToken);
  }
  return data;
}

export function apiGet(path, opts = {}) {
  return apiRequest(path, { ...opts, method: 'GET' });
}

export function apiPost(path, body = {}, opts = {}) {
  return apiRequest(path, { ...opts, method: 'POST', body });
}

export function apiPut(path, body = {}, opts = {}) {
  return apiRequest(path, { ...opts, method: 'PUT', body });
}

export function apiPatch(path, body = {}, opts = {}) {
  return apiRequest(path, { ...opts, method: 'PATCH', body });
}

export function apiDelete(path, opts = {}) {
  return apiRequest(path, { ...opts, method: 'DELETE' });
}
