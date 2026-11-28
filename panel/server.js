import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createPermissionsStore } from '../src/tools/permissionRegistry.js';
import { createMemoryStore } from '../src/utils/memory.js';
import { createSettingsStore } from '../src/utils/settings.js';
import { createPanelRuntimeConfig } from './config.js';
import { createAuthService } from './middleware/auth.js';
import { createOriginGuard } from './middleware/originGuard.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createConfigRoutes } from './routes/configRoutes.js';
import { createSystemRoutes } from './routes/systemRoutes.js';
import { createAuditService } from './services/auditService.js';
import { createBackupService } from './services/backupService.js';
import { createBotIpcClient } from './services/botIpcClient.js';
import { createEnvService } from './services/envService.js';
import { createProcessManager } from './services/processManager.js';
import {
  applySecurityHeaders,
  HttpError,
  sendJsonError,
} from './utils/http.js';
import { redactSecrets } from './utils/redact.js';

const STATIC_MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.woff2', 'font/woff2'],
  ['.png', 'image/png'],
]);

const PLACEHOLDER_HTML = [
  '<!doctype html>',
  '<html lang="id">',
  '<head>',
  '  <meta charset="utf-8">',
  '  <meta name="viewport" content="width=device-width, initial-scale=1">',
  '  <title>Aisyah Control Panel</title>',
  '</head>',
  '<body>',
  '  <main><h1>Aisyah Control Panel API</h1><p>Backend panel aktif. Antarmuka panel/public belum dibangun.</p></main>',
  '</body>',
  '</html>',
].join('\n');

function matchRoute(patternSegments, pathSegments) {
  if (patternSegments.length !== pathSegments.length) return null;
  const params = {};
  for (let i = 0; i < patternSegments.length; i++) {
    const pat = patternSegments[i];
    const seg = pathSegments[i];
    if (pat.startsWith(':')) {
      try {
        params[pat.slice(1)] = decodeURIComponent(seg);
      } catch {
        return null;
      }
    } else if (pat !== seg) {
      return null;
    }
  }
  return params;
}

function hasRawTraversal(rawUrlPath) {
  const pathOnly = String(rawUrlPath || '/').split('?')[0];
  if (pathOnly.includes('\\') || pathOnly.includes('\0')) {
    return { bad: true, reason: 'invalid_chars' };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return { bad: true, reason: 'malformed_uri' };
  }

  if (decoded.includes('\\') || decoded.includes('\0')) {
    return { bad: true, reason: 'invalid_chars' };
  }

  const rawSegs = pathOnly.split('/');
  const decSegs = decoded.split('/');
  if (rawSegs.includes('..') || decSegs.includes('..')) {
    return { bad: true, reason: 'traversal' };
  }

  return { bad: false, decodedPath: decoded };
}

export function createPanelServer(options = {}) {
  const configOverrides = options.config ? options.config : options;
  const runtimeConfig = createPanelRuntimeConfig(configOverrides, options.env || process.env);

  const memoryStore =
    options.memoryStore ||
    createMemoryStore({
      mdPath: runtimeConfig.memoryMdFile,
      jsonPath: runtimeConfig.memoryJsonFile,
      maxEntries: runtimeConfig.maxMemoryEntries,
    });

  const permissionsStore =
    options.permissionsStore ||
    createPermissionsStore({
      filePath: runtimeConfig.permissionsJsonFile,
      botAdminUserIds: runtimeConfig.botAdminUserIds,
    });

  const settingsStore =
    options.settingsStore ||
    createSettingsStore({
      filePath: runtimeConfig.settingsJsonFile,
      envConfig: runtimeConfig,
    });

  const extraSecretsFn = () => [
    runtimeConfig.discordToken,
    runtimeConfig.openaiApiKey,
    runtimeConfig.openaiImageApiKey,
    runtimeConfig.panelPasswordHash,
    runtimeConfig.panelSessionSecret,
    runtimeConfig.panelOriginSecret,
    runtimeConfig.panelTotpSecret,
  ];

  const auditService =
    options.auditService ||
    createAuditService({
      auditLogFile: runtimeConfig.auditLogFile,
      extraSecretsFn,
    });

  const backupService =
    options.backupService ||
    createBackupService({
      backupsDir: runtimeConfig.backupsDir,
      retention: runtimeConfig.panelBackupRetention,
      targetFiles: {
        prompt: runtimeConfig.promptFile,
        memory: runtimeConfig.memoryMdFile,
        env: runtimeConfig.envFile,
        permissions: runtimeConfig.permissionsJsonFile,
        settings: runtimeConfig.settingsJsonFile,
      },
      runtimeConfig,
      memoryStore,
      permissionsStore,
      settingsStore,
    });

  const envService =
    options.envService ||
    createEnvService({
      envFile: runtimeConfig.envFile,
      backupService,
    });

  const botIpcClient =
    options.botIpcClient ||
    createBotIpcClient({
      socketPath: runtimeConfig.botIpcPath,
    });

  const processManager =
    options.processManager ||
    createProcessManager({
      runtimeConfig,
      botIpcClient,
      extraSecretsFn,
      execFileFn: options.execFileFn,
      spawnFn: options.spawnFn,
    });

  const originGuard = createOriginGuard(runtimeConfig);
  const auth = createAuthService(runtimeConfig, options.authOptions);

  const authRoutes = createAuthRoutes({
    runtimeConfig,
    auth,
    originGuard,
    envService,
    auditService,
  });

  const systemRoutes = createSystemRoutes({
    runtimeConfig,
    botIpcClient,
    processManager,
    auditService,
    memoryStore,
    permissionsStore,
    settingsStore,
  });

  const configRoutes = createConfigRoutes({
    runtimeConfig,
    memoryStore,
    permissionsStore,
    settingsStore,
    backupService,
    envService,
    auditService,
  });

  const routes = [
    // Auth
    { method: 'GET', path: '/api/auth/session', public: true, handler: authRoutes.handleGetSession },
    { method: 'GET', path: '/api/auth/discord', public: true, handler: authRoutes.handleDiscordOAuth },
    { method: 'POST', path: '/api/auth/login', public: true, handler: authRoutes.handleLogin },
    { method: 'POST', path: '/api/auth/logout', handler: authRoutes.handleLogout },
    { method: 'POST', path: '/api/auth/change-password', handler: authRoutes.handleChangePassword },

    // System & Runtime
    { method: 'GET', path: '/api/system/overview', handler: systemRoutes.handleOverview },
    { method: 'POST', path: '/api/system/bot/:action', handler: systemRoutes.handleBotControl },
    { method: 'GET', path: '/api/system/audit', handler: systemRoutes.handleGetAudit },
    { method: 'GET', path: '/api/discord/guilds', handler: systemRoutes.handleGetGuilds },
    {
      method: 'GET',
      path: '/api/discord/guilds/:guildId/resources',
      handler: systemRoutes.handleGetGuildResources,
    },
    {
      method: 'GET',
      path: '/api/discord/guilds/:guildId/members',
      handler: systemRoutes.handleGetGuildMembers,
    },
    {
      method: 'GET',
      path: '/api/discord/channels/:channelId/messages',
      handler: systemRoutes.handleGetChannelMessages,
    },
    {
      method: 'POST',
      path: '/api/discord/channels/:channelId/messages',
      handler: systemRoutes.handleSendChannelMessage,
    },
    {
      method: 'PATCH',
      path: '/api/discord/channels/:channelId/messages/:messageId',
      handler: systemRoutes.handleEditChannelMessage,
    },
    {
      method: 'PUT',
      path: '/api/discord/channels/:channelId/messages/:messageId',
      handler: systemRoutes.handleEditChannelMessage,
    },
    {
      method: 'DELETE',
      path: '/api/discord/channels/:channelId/messages/:messageId',
      handler: systemRoutes.handleDeleteChannelMessage,
    },
    { method: 'GET', path: '/api/runtime/music', handler: systemRoutes.handleGetRuntimeMusic },
    {
      method: 'POST',
      path: '/api/runtime/music/:guildId/action',
      handler: systemRoutes.handleRuntimeMusicAction,
    },
    { method: 'GET', path: '/api/runtime/history', handler: systemRoutes.handleGetRuntimeHistory },
    {
      method: 'PATCH',
      path: '/api/runtime/history/:channelId/:index',
      handler: systemRoutes.handleUpdateRuntimeHistory,
    },
    { method: 'POST', path: '/api/runtime/history/clear', handler: systemRoutes.handleClearHistory },
    {
      method: 'POST',
      path: '/api/runtime/image-cooldown/clear',
      handler: systemRoutes.handleClearImageCooldown,
    },
    { method: 'GET', path: '/api/logs', handler: systemRoutes.handleGetLogs },
    { method: 'GET', path: '/api/logs/stream', handler: systemRoutes.handleStreamLogs },

    // Prompt
    { method: 'GET', path: '/api/prompt', handler: configRoutes.handleGetPrompt },
    { method: 'PUT', path: '/api/prompt', handler: configRoutes.handlePutPrompt },

    // Memory
    { method: 'GET', path: '/api/memory', handler: configRoutes.handleGetMemory },
    {
      method: 'PUT',
      path: '/api/memory/profiles/:userId',
      handler: configRoutes.handlePutMemoryProfile,
    },
    {
      method: 'DELETE',
      path: '/api/memory/profiles/:userId',
      handler: configRoutes.handleDeleteMemoryProfile,
    },
    { method: 'POST', path: '/api/memory/entries', handler: configRoutes.handleCreateMemoryEntry },
    { method: 'PUT', path: '/api/memory/entries/:id', handler: configRoutes.handleUpdateMemoryEntry },
    {
      method: 'DELETE',
      path: '/api/memory/entries/:id',
      handler: configRoutes.handleDeleteMemoryEntry,
    },
    { method: 'GET', path: '/api/memory/raw', handler: configRoutes.handleGetMemoryRaw },
    { method: 'PUT', path: '/api/memory/raw', handler: configRoutes.handlePutMemoryRaw },

    // Permissions & Settings & Env
    { method: 'GET', path: '/api/permissions', handler: configRoutes.handleGetPermissions },
    { method: 'PUT', path: '/api/permissions', handler: configRoutes.handlePutPermissions },
    { method: 'POST', path: '/api/permissions/reset', handler: configRoutes.handleResetPermissions },
    { method: 'GET', path: '/api/settings', handler: configRoutes.handleGetSettings },
    { method: 'PUT', path: '/api/settings', handler: configRoutes.handlePutSettings },
    { method: 'GET', path: '/api/env', handler: configRoutes.handleGetEnv },
    { method: 'PUT', path: '/api/env', handler: configRoutes.handlePutEnv },

    // Backups
    { method: 'GET', path: '/api/backups', handler: configRoutes.handleListBackups },
    {
      method: 'GET',
      path: '/api/backups/:target/:backupId',
      handler: configRoutes.handleGetBackupDetail,
    },
    {
      method: 'POST',
      path: '/api/backups/:target/:backupId/restore',
      handler: configRoutes.handleRestoreBackup,
    },
  ].map((route) => ({
    ...route,
    segments: route.path.split('/').filter(Boolean),
  }));

  async function serveStaticFile(req, res, url) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Metode HTTP tidak diizinkan.');
    }

    const publicRoot = path.resolve(runtimeConfig.publicDir);
    const pathname = url.pathname || '/';

    if (pathname === '/favicon.ico') {
      const svgPath = path.join(publicRoot, 'favicon.svg');
      try {
        const stat = await fs.stat(svgPath);
        if (stat.isFile()) {
          const buf = await fs.readFile(svgPath);
          applySecurityHeaders(res, { isApi: false, includeCsp: true });
          res.setHeader('Cache-Control', 'no-cache');
          res.writeHead(200, {
            'Content-Type': 'image/svg+xml',
            'Content-Length': buf.length,
          });
          res.end(method === 'HEAD' ? undefined : buf);
          return;
        }
      } catch {
        // Fallback 204 No Content
      }
      applySecurityHeaders(res, { isApi: false, includeCsp: true });
      res.setHeader('Cache-Control', 'no-cache');
      res.writeHead(204);
      res.end();
      return;
    }

    const requestedRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const targetPath = path.resolve(publicRoot, requestedRel);
    const relFromPublic = path.relative(publicRoot, targetPath);

    if (!relFromPublic || relFromPublic.startsWith('..') || path.isAbsolute(relFromPublic)) {
      return sendJsonError(res, 403, 'FORBIDDEN', 'Akses path di luar direktori publik ditolak.');
    }

    let resolvedRealPublic = publicRoot;
    try {
      resolvedRealPublic = await fs.realpath(publicRoot);
    } catch {
      // publicDir mungkin belum ada sebelum Tahap 3
    }

    let stat = null;
    try {
      stat = await fs.stat(targetPath);
    } catch {
      stat = null;
    }

    if (stat && stat.isFile()) {
      const realTarget = await fs.realpath(targetPath);
      const realRel = path.relative(resolvedRealPublic, realTarget);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        return sendJsonError(res, 403, 'FORBIDDEN', 'Akses symlink di luar direktori publik ditolak.');
      }

      const ext = path.extname(targetPath).toLowerCase();
      const mimeType = STATIC_MIME_TYPES.get(ext) || 'application/octet-stream';
      const isImmutableFont =
        pathname.startsWith('/assets/fonts/') && (ext === '.ttf' || ext === '.otf' || ext === '.woff2');

      const data = await fs.readFile(targetPath);
      applySecurityHeaders(res, { isApi: false, includeCsp: true });
      res.setHeader(
        'Cache-Control',
        isImmutableFont ? 'public, max-age=31536000, immutable' : 'no-cache'
      );
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Length': data.length,
      });
      res.end(method === 'HEAD' ? undefined : data);
      return;
    }

    // Fallback aman untuk root "/" atau route SPA tanpa ekstensi ketika panel/public belum dibangun
    const hasExtension = Boolean(path.extname(pathname));
    if (pathname === '/' || pathname === '/index.html' || !hasExtension) {
      const indexFile = path.join(publicRoot, 'index.html');
      try {
        const indexStat = await fs.stat(indexFile);
        if (indexStat.isFile()) {
          const data = await fs.readFile(indexFile);
          applySecurityHeaders(res, { isApi: false, includeCsp: true });
          res.setHeader('Cache-Control', 'no-cache');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': data.length,
          });
          res.end(method === 'HEAD' ? undefined : data);
          return;
        }
      } catch {
        // index.html belum dibangun (Tahap 3)
      }

      if (pathname === '/' || pathname === '/index.html') {
        const buf = Buffer.from(PLACEHOLDER_HTML, 'utf8');
        applySecurityHeaders(res, { isApi: false, includeCsp: true });
        res.setHeader('Cache-Control', 'no-cache');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': buf.length,
        });
        res.end(method === 'HEAD' ? undefined : buf);
        return;
      }
    }

    applySecurityHeaders(res, { isApi: false, includeCsp: true });
    return sendJsonError(res, 404, 'NOT_FOUND', 'Berkas statis tidak ditemukan.');
  }

  async function handleRequest(req, res) {
    try {
      // 1. Verifikasi X-Panel-Origin-Secret jika diaktifkan
      const originCheck = originGuard.verifyOriginSecret(req);
      if (!originCheck.ok) {
        return sendJsonError(res, originCheck.status, originCheck.code, originCheck.message);
      }

      // 2. Cek raw URL terhadap path traversal & karakter terlarang sebelum normalisasi URL
      const traversalCheck = hasRawTraversal(req.url);
      if (traversalCheck.bad) {
        const isApiRaw = String(req.url || '').startsWith('/api/');
        if (traversalCheck.reason === 'traversal') {
          return sendJsonError(
            res,
            isApiRaw ? 400 : 403,
            isApiRaw ? 'INVALID_PATH' : 'FORBIDDEN',
            'Path traversal tidak diizinkan.'
          );
        }
        return sendJsonError(res, 400, 'BAD_REQUEST', 'URL request tidak valid.');
      }

      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const method = String(req.method || 'GET').toUpperCase();

      if (pathname.startsWith('/api/')) {
        const pathSegments = pathname.split('/').filter(Boolean);
        let matchedRoute = null;
        let matchedParams = null;

        for (const route of routes) {
          if (route.method !== method) continue;
          const params = matchRoute(route.segments, pathSegments);
          if (params) {
            matchedRoute = route;
            matchedParams = params;
            break;
          }
        }

        if (!matchedRoute) {
          return sendJsonError(
            res,
            404,
            'NOT_FOUND',
            `Endpoint API ${method} ${pathname} tidak ditemukan.`
          );
        }

        let session = null;
        if (!matchedRoute.public) {
          session = auth.readSessionFromRequest(req);
          if (!session) {
            return sendJsonError(
              res,
              401,
              'UNAUTHORIZED',
              'Autentikasi dibutuhkan. Silakan login terlebih dahulu.'
            );
          }

          if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            const csrfCheck = originGuard.verifyCsrf(req, session);
            if (!csrfCheck.ok) {
              return sendJsonError(res, csrfCheck.status, csrfCheck.code, csrfCheck.message);
            }
          }
        }

        await matchedRoute.handler(req, res, {
          url,
          params: matchedParams,
          session,
        });
        return;
      }

      await serveStaticFile(req, res, url);
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJsonError(res, err.status, err.code, err.message, err.details, err.headers);
      }

      console.error('[Panel Error]', redactSecrets(err?.stack || err?.message || err, extraSecretsFn()));
      if (!res.headersSent) {
        return sendJsonError(
          res,
          500,
          'INTERNAL_ERROR',
          'Terjadi kesalahan internal pada server panel.'
        );
      }
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  const server = http.createServer(handleRequest);
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  let started = false;

  async function start() {
    if (started && server.listening) {
      return address();
    }
    await new Promise((resolve, reject) => {
      const onErr = (err) => {
        server.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        server.off('error', onErr);
        started = true;
        resolve();
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(runtimeConfig.panelPort, runtimeConfig.panelHost);
    });
    return address();
  }

  function address() {
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      return {
        host: runtimeConfig.panelHost,
        port: runtimeConfig.panelPort,
        url: `http://${runtimeConfig.panelHost}:${runtimeConfig.panelPort}`,
      };
    }
    const host = addr.address === '::' ? '127.0.0.1' : addr.address;
    return {
      host,
      port: addr.port,
      url: `http://${host}:${addr.port}`,
    };
  }

  async function stop() {
    started = false;
    await processManager.shutdown().catch(() => {});
    if (server.listening) {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
      });
    }
  }

  return {
    server,
    config: runtimeConfig,
    auth,
    services: {
      auditService,
      backupService,
      envService,
      botIpcClient,
      processManager,
      memoryStore,
      permissionsStore,
      settingsStore,
    },
    start,
    stop,
    address,
  };
}

const currentModuleRealPath = fsSync.realpathSync(fileURLToPath(import.meta.url));
function isCurrentScriptPath(candidate) {
  if (!candidate) return false;
  try {
    return fsSync.realpathSync(path.resolve(candidate)) === currentModuleRealPath;
  } catch {
    return path.resolve(candidate) === currentModuleRealPath;
  }
}

const isMainModule =
  isCurrentScriptPath(process.argv[1]) || isCurrentScriptPath(process.env.pm_exec_path);

if (isMainModule) {
  if (process.env.pm_id !== undefined) {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fsSync.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: true });
    }
  }
  const panel = createPanelServer();

  const shutdown = async (signal) => {
    console.log(`[Panel] Menerima sinyal ${signal}, menghentikan server panel...`);
    await panel.stop().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  panel
    .start()
    .then(({ url }) => {
      console.log(`[Panel] Aisyah Control Panel aktif di ${url}`);
      if (!panel.auth.isAuthConfigured()) {
        console.warn(
          '[Panel Warning] PANEL_PASSWORD_HASH atau PANEL_SESSION_SECRET belum dikonfigurasi. Jalankan npm run panel:password untuk mengatur password login.'
        );
      }
    })
    .catch((err) => {
      console.error('[Panel Error] Gagal memulai server panel:', err?.message || err);
      process.exit(1);
    });
}
