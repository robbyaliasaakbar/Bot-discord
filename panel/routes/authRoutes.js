import { randomBytes } from 'node:crypto';
import {
  DEFAULT_MAX_BODY_BYTES,
  readJsonBody,
  sendJsonError,
  sendJsonOk,
} from '../utils/http.js';

export function createAuthRoutes({
  runtimeConfig,
  auth,
  originGuard,
  envService,
  auditService,
}) {
  async function handleGetSession(req, res) {
    const session = auth.readSessionFromRequest(req);
    return sendJsonOk(res, {
      authenticated: Boolean(session),
      authMode: runtimeConfig.panelAuthMode,
      oauth2Enabled: Boolean(runtimeConfig.oauth2Enabled),
      totpRequired: auth.isTotpRequired(),
      authConfigured: auth.isAuthConfigured(),
      csrfToken: session ? session.csrfToken : null,
      user: session
        ? {
            sub: session.sub,
            role: session.role,
            authMethod: session.authMethod,
          }
        : null,
    });
  }

  async function handleDiscordOAuth(req, res) {
    if (!runtimeConfig.oauth2Enabled) {
      return sendJsonError(
        res,
        501,
        'OAUTH_NOT_CONFIGURED',
        'Login Discord OAuth2 belum dikonfigurasi pada server panel.'
      );
    }

    return sendJsonError(
      res,
      501,
      'OAUTH_NOT_CONFIGURED',
      'Endpoint Discord OAuth2 masih berupa placeholder pada tahap ini.'
    );
  }

  async function handleLogin(req, res) {
    const sameOrigin = originGuard.verifySameOriginHeaders(req);
    if (!sameOrigin.ok) {
      return sendJsonError(res, sameOrigin.status, sameOrigin.code, sameOrigin.message);
    }

    const clientIp = auth.getClientIpFromRequest(req);
    const rateCheck = auth.checkRateLimit(clientIp);
    if (!rateCheck.allowed) {
      return sendJsonError(
        res,
        429,
        'RATE_LIMITED',
        `Terlalu banyak percobaan login gagal. Coba lagi dalam ${rateCheck.retryAfterSeconds} detik.`,
        { retryAfterSeconds: rateCheck.retryAfterSeconds },
        { 'Retry-After': String(rateCheck.retryAfterSeconds) }
      );
    }

    if (!auth.isAuthConfigured()) {
      return sendJsonError(
        res,
        503,
        'AUTH_NOT_CONFIGURED',
        'Autentikasi panel belum dikonfigurasi. Jalankan npm run panel:password terlebih dahulu.'
      );
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const password = typeof body.password === 'string' ? body.password : '';
    const totpCode = body.totpCode !== undefined && body.totpCode !== null ? String(body.totpCode).trim() : '';

    if (!password) {
      auth.recordLoginFailure(clientIp);
      await auditService
        .logEvent({
          actor: 'anonymous',
          action: 'auth.login',
          target: 'panel',
          status: 'failed',
          ip: clientIp,
          details: { reason: 'empty_password' },
        })
        .catch(() => {});
      return sendJsonError(res, 401, 'INVALID_CREDENTIALS', 'Password panel tidak valid.');
    }

    const passwordOk = await auth.verifyPassword(password, runtimeConfig.panelPasswordHash);
    if (!passwordOk) {
      auth.recordLoginFailure(clientIp);
      await auditService
        .logEvent({
          actor: 'anonymous',
          action: 'auth.login',
          target: 'panel',
          status: 'failed',
          ip: clientIp,
          details: { reason: 'invalid_password' },
        })
        .catch(() => {});
      return sendJsonError(res, 401, 'INVALID_CREDENTIALS', 'Password panel salah.');
    }

    if (auth.isTotpRequired()) {
      if (!totpCode) {
        auth.recordLoginFailure(clientIp);
        return sendJsonError(
          res,
          401,
          'TOTP_REQUIRED',
          'Kode TOTP 6 digit wajib diisi untuk akun ini.'
        );
      }

      if (!auth.verifyTotpCode(totpCode)) {
        auth.recordLoginFailure(clientIp);
        await auditService
          .logEvent({
            actor: 'anonymous',
            action: 'auth.login',
            target: 'panel',
            status: 'failed',
            ip: clientIp,
            details: { reason: 'invalid_totp' },
          })
          .catch(() => {});
        return sendJsonError(res, 401, 'INVALID_TOTP', 'Kode TOTP tidak valid atau sudah kadaluwarsa.');
      }
    }

    auth.clearLoginFailures(clientIp);
    const { payload, token, ttlSeconds } = auth.createSessionRecord({
      sub: 'admin',
      role: 'super_admin',
      authMethod: 'local',
    });

    await auditService
      .logEvent({
        actor: payload.sub,
        action: 'auth.login',
        target: 'panel',
        status: 'ok',
        ip: clientIp,
      })
      .catch(() => {});

    const cookieHeader = auth.buildSetSessionCookieHeader(req, token, ttlSeconds);
    return sendJsonOk(
      res,
      {
        authenticated: true,
        csrfToken: payload.csrfToken,
        user: {
          sub: payload.sub,
          role: payload.role,
          authMethod: payload.authMethod,
        },
      },
      200,
      { 'Set-Cookie': cookieHeader }
    );
  }

  async function handleLogout(req, res, { session }) {
    const clientIp = auth.getClientIpFromRequest(req);
    auth.revokeJti(session.jti, session.exp);

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'auth.logout',
        target: 'panel',
        status: 'ok',
        ip: clientIp,
      })
      .catch(() => {});

    const clearHeader = auth.buildClearSessionCookieHeader(req);
    return sendJsonOk(res, { loggedOut: true }, 200, { 'Set-Cookie': clearHeader });
  }

  async function handleChangePassword(req, res, { session }) {
    const clientIp = auth.getClientIpFromRequest(req);
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Password saat ini (currentPassword) wajib diisi.',
        { field: 'currentPassword' }
      );
    }

    if (newPassword.length < 10) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Password baru minimal 10 karakter.',
        { field: 'newPassword', minLength: 10 }
      );
    }

    if (newPassword.length > 256 || /[\r\n\0]/.test(newPassword)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Password baru maksimal 256 karakter dan tidak boleh mengandung karakter kontrol.',
        { field: 'newPassword' }
      );
    }

    const currentValid = await auth.verifyPassword(
      currentPassword,
      runtimeConfig.panelPasswordHash
    );
    if (!currentValid) {
      await auditService
        .logEvent({
          actor: session.sub,
          action: 'auth.change_password',
          target: 'panel',
          status: 'failed',
          ip: clientIp,
          details: { reason: 'invalid_current_password' },
        })
        .catch(() => {});
      return sendJsonError(res, 401, 'INVALID_CREDENTIALS', 'Password saat ini salah.');
    }

    const nextHash = await auth.hashPassword(newPassword);
    const envUpdates = {
      PANEL_PASSWORD_HASH: nextHash,
    };
    if (!runtimeConfig.panelSessionSecret) {
      const nextSecret = randomBytes(32).toString('hex');
      envUpdates.PANEL_SESSION_SECRET = nextSecret;
      runtimeConfig.panelSessionSecret = nextSecret;
    }

    await envService.setInternalKeys(envUpdates);
    runtimeConfig.panelPasswordHash = nextHash;

    // Revoke session lama dan rotasi jti + csrfToken pada cookie baru
    auth.revokeJti(session.jti, session.exp);
    const rotated = auth.createSessionRecord({
      sub: session.sub || 'admin',
      role: session.role || 'super_admin',
      authMethod: session.authMethod || 'local',
    });

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'auth.change_password',
        target: 'panel',
        status: 'ok',
        ip: clientIp,
      })
      .catch(() => {});

    const cookieHeader = auth.buildSetSessionCookieHeader(
      req,
      rotated.token,
      rotated.ttlSeconds
    );
    return sendJsonOk(
      res,
      {
        changed: true,
        csrfToken: rotated.payload.csrfToken,
      },
      200,
      { 'Set-Cookie': cookieHeader }
    );
  }

  return {
    handleGetSession,
    handleDiscordOAuth,
    handleLogin,
    handleLogout,
    handleChangePassword,
  };
}
