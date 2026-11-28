import fs from 'node:fs/promises';
import { computeSha256 } from '../../src/utils/jsonStore.js';
import {
  DEFAULT_MAX_BODY_BYTES,
  readJsonBody,
  sendJsonError,
  sendJsonOk,
} from '../utils/http.js';
import { redactSecrets } from '../utils/redact.js';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const SAFE_GUILD_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_DISCORD_MESSAGE_CHARS = 2000;
const MAX_HISTORY_EDIT_CHARS = 4000;

function buildSafeAuditPreview(text, runtimeConfig, maxLen = 80) {
  const secrets = [
    runtimeConfig?.discordToken,
    runtimeConfig?.openaiApiKey,
    runtimeConfig?.openaiImageApiKey,
    runtimeConfig?.panelPasswordHash,
    runtimeConfig?.panelSessionSecret,
    runtimeConfig?.panelOriginSecret,
    runtimeConfig?.panelTotpSecret,
  ];
  const redacted = redactSecrets(String(text || ''), secrets)
    .replace(/\s+/g, ' ')
    .trim();
  if (redacted.length <= maxLen) return redacted;
  return `${redacted.slice(0, maxLen - 3)}...`;
}

function validateContentInput(rawContent, maxLen) {
  if (typeof rawContent !== 'string' || /\0/.test(rawContent)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Field content harus berupa string valid tanpa karakter null byte.',
      details: { field: 'content' },
    };
  }
  const trimmed = rawContent.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Field content tidak boleh kosong.',
      details: { field: 'content' },
    };
  }
  if (trimmed.length > maxLen) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Field content maksimal ${maxLen} karakter.`,
      details: { field: 'content', maxLength: maxLen },
    };
  }
  return { ok: true, content: trimmed };
}

async function getFileMeta(filePath) {
  try {
    const [raw, stat] = await Promise.all([fs.readFile(filePath, 'utf8'), fs.stat(filePath)]);
    return {
      exists: true,
      sha256: computeSha256(raw),
      sizeBytes: stat.size,
      updatedAt: new Date(stat.mtimeMs).toISOString(),
      raw,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        exists: false,
        sha256: computeSha256(''),
        sizeBytes: 0,
        updatedAt: null,
        raw: '',
      };
    }
    throw err;
  }
}

export function createSystemRoutes({
  runtimeConfig,
  botIpcClient,
  processManager,
  auditService,
  memoryStore,
  permissionsStore,
  settingsStore,
}) {
  async function handleOverview(req, res) {
    const [procStatus, ipcOverview, promptMeta, memoryData, permLoaded, settingsLoaded] =
      await Promise.all([
        processManager.getStatus().catch(() => ({
          driver: 'offline',
          online: false,
          status: 'stopped',
          pid: null,
          memoryRssMb: null,
        })),
        botIpcClient.call('overview', {}, { timeoutMs: 1200 }),
        getFileMeta(runtimeConfig.promptFile),
        memoryStore.sync().catch(() => null),
        permissionsStore.load().catch(() => null),
        settingsStore.load().catch(() => null),
      ]);

    const botOnline = Boolean(ipcOverview.ok && ipcOverview.data?.online);
    const botData = ipcOverview.ok ? ipcOverview.data : {};

    const bot = {
      online: botOnline,
      discordReady: Boolean(botData.discordReady),
      tag: botData.tag ?? null,
      userId: botData.userId ?? null,
      pingMs: botData.pingMs ?? null,
      uptimeSeconds: botData.uptimeSeconds ?? 0,
      guildCount: botData.guildCount ?? 0,
      memoryRssMb: botData.memoryRssMb ?? procStatus.memoryRssMb ?? 0,
      runtimeDriver: procStatus.driver || (botOnline ? 'external' : 'offline'),
      pid: botData.pid ?? procStatus.pid ?? null,
    };

    const memMdMeta = await getFileMeta(runtimeConfig.memoryMdFile);

    return sendJsonOk(res, {
      bot,
      panel: {
        uptimeSeconds: Math.floor(process.uptime()),
        memoryRssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
        nodeVersion: process.version,
        authMode: runtimeConfig.panelAuthMode,
      },
      files: {
        prompt: {
          exists: promptMeta.exists,
          source: promptMeta.exists && promptMeta.raw.trim() ? 'file' : 'fallback',
          sha256: promptMeta.sha256,
          sizeBytes: promptMeta.sizeBytes,
          updatedAt: promptMeta.updatedAt,
        },
        memory: {
          exists: memMdMeta.exists,
          profiles: memoryData?.memberProfiles?.length ?? 0,
          entries: memoryData?.entries?.length ?? 0,
          sha256: memoryData?.source?.mdSha256 ?? memMdMeta.sha256,
          sizeBytes: memMdMeta.sizeBytes,
          updatedAt: memMdMeta.updatedAt,
        },
        permissions: {
          exists: Boolean(permLoaded),
          sha256: permLoaded?.sha256 ?? null,
          sizeBytes: permLoaded?.sizeBytes ?? 0,
          updatedAt: permLoaded?.updatedAt ?? null,
        },
        settings: {
          exists: Boolean(settingsLoaded),
          sha256: settingsLoaded?.sha256 ?? null,
          sizeBytes: settingsLoaded?.sizeBytes ?? 0,
          updatedAt: settingsLoaded?.updatedAt ?? null,
        },
      },
      musicActiveGuilds: botData.musicActiveGuilds ?? 0,
    });
  }

  async function handleBotControl(req, res, { session, params }) {
    const action = String(params.action || '').trim().toLowerCase();
    if (!['start', 'restart', 'stop'].includes(action)) {
      return sendJsonError(res, 404, 'NOT_FOUND', 'Endpoint kontrol bot tidak ditemukan.');
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    if (body.confirm !== true) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        `Aksi ${action} bot membutuhkan konfirmasi { confirm: true }.`,
        { field: 'confirm' }
      );
    }

    const result = await processManager.controlBot(action);
    if (!result.ok) {
      await auditService
        .logEvent({
          actor: session.sub,
          action: `bot.${action}`,
          target: runtimeConfig.pm2AppName,
          status: 'failed',
          details: { code: result.code },
        })
        .catch(() => {});
      return sendJsonError(
        res,
        result.status || 500,
        result.code || 'PROCESS_CONTROL_FAILED',
        result.message,
        result.details || {}
      );
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: `bot.${action}`,
        target: runtimeConfig.pm2AppName,
        status: 'ok',
        details: result.data,
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleGetAudit(req, res, { url }) {
    const rawLimit = url.searchParams.get('limit') || '50';
    const entries = await auditService.readRecent({ limit: rawLimit });
    return sendJsonOk(res, { entries });
  }

  async function handleGetGuilds(req, res) {
    const result = await botIpcClient.call('guilds');
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleGetGuildResources(req, res, { params }) {
    const guildId = String(params.guildId || '').trim();
    if (!SAFE_GUILD_ID_RE.test(guildId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format guildId tidak valid.', {
        field: 'guildId',
      });
    }

    const result = await botIpcClient.call('guildResources', { guildId });
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleGetGuildMembers(req, res, { params, url }) {
    const guildId = String(params.guildId || '').trim();
    if (!SAFE_GUILD_ID_RE.test(guildId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format guildId tidak valid.', {
        field: 'guildId',
      });
    }

    const q = url.searchParams.get('q') || '';
    const ids = url.searchParams.get('ids') || '';
    const onlyBots = ['1', 'true', 'yes'].includes(
      String(url.searchParams.get('onlyBots') || '').trim().toLowerCase()
    );
    const limit = Number.parseInt(url.searchParams.get('limit') || '25', 10) || 25;

    const result = await botIpcClient.call('guildMembers', {
      guildId,
      q,
      ids,
      onlyBots,
      limit,
    });
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleGetRuntimeMusic(req, res) {
    const result = await botIpcClient.call('musicSessions');
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleRuntimeMusicAction(req, res, { session, params }) {
    const guildId = String(params.guildId || '').trim();
    if (!SAFE_GUILD_ID_RE.test(guildId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format guildId tidak valid.', {
        field: 'guildId',
      });
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const action = String(body.action || '').trim().toLowerCase();
    if (!['pause', 'resume', 'skip', 'stop', 'set_volume', 'set_loop'].includes(action)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Aksi musik harus salah satu dari pause, resume, skip, stop, set_volume, atau set_loop.',
        { field: 'action' }
      );
    }

    if (action === 'set_volume') {
      const vol = Number(body.volume);
      if (!Number.isInteger(vol) || vol < 0 || vol > 150) {
        return sendJsonError(
          res,
          400,
          'VALIDATION_ERROR',
          'Volume harus bilangan bulat antara 0 sampai 150.',
          { field: 'volume' }
        );
      }
    }

    if (action === 'set_loop') {
      const mode = String(body.mode || '').trim().toLowerCase();
      if (!['off', 'track', 'queue'].includes(mode)) {
        return sendJsonError(
          res,
          400,
          'VALIDATION_ERROR',
          'Mode loop harus salah satu dari off, track, atau queue.',
          { field: 'mode' }
        );
      }
    }

    const result = await botIpcClient.call('musicAction', {
      guildId,
      action,
      volume: body.volume,
      mode: body.mode,
    });
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'runtime.music_action',
        target: guildId,
        status: 'ok',
        details: { action, volume: body.volume, mode: body.mode },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleClearHistory(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const channelId =
      body.channelId !== undefined && body.channelId !== null && String(body.channelId).trim() !== ''
        ? String(body.channelId).trim()
        : null;

    if (channelId && !SNOWFLAKE_RE.test(channelId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'channelId harus berupa ID Discord 17-20 digit.',
        { field: 'channelId' }
      );
    }

    const result = await botIpcClient.call('clearHistory', { channelId });
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'runtime.history_clear',
        target: channelId || 'all',
        status: 'ok',
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleClearImageCooldown(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const userId =
      body.userId !== undefined && body.userId !== null && String(body.userId).trim() !== ''
        ? String(body.userId).trim()
        : null;

    if (userId && !SNOWFLAKE_RE.test(userId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'userId harus berupa ID Discord 17-20 digit.',
        { field: 'userId' }
      );
    }

    const result = await botIpcClient.call('clearImageCooldown', { userId });
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'runtime.cooldown_clear',
        target: userId || 'all',
        status: 'ok',
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleGetChannelMessages(req, res, { params, url }) {
    const channelId = String(params.channelId || '').trim();
    if (!SAFE_ID_RE.test(channelId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format channelId tidak valid.', {
        field: 'channelId',
      });
    }

    const rawBefore = url.searchParams.get('before');
    const before = rawBefore && rawBefore.trim() !== '' ? rawBefore.trim() : null;
    if (before && !SAFE_ID_RE.test(before)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format parameter before tidak valid.', {
        field: 'before',
      });
    }

    const parsedLimit = Number.parseInt(url.searchParams.get('limit') || '40', 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 40;

    const result = await botIpcClient.call(
      'channelMessages',
      { channelId, limit, before },
      { timeoutMs: 6000 }
    );
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleEditChannelMessage(req, res, { session, params }) {
    const channelId = String(params.channelId || '').trim();
    if (!SAFE_ID_RE.test(channelId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format channelId tidak valid.', {
        field: 'channelId',
      });
    }

    const messageId = String(params.messageId || '').trim();
    if (!SAFE_ID_RE.test(messageId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format messageId tidak valid.', {
        field: 'messageId',
      });
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const contentCheck = validateContentInput(body.content, MAX_DISCORD_MESSAGE_CHARS);
    if (!contentCheck.ok) {
      return sendJsonError(
        res,
        400,
        contentCheck.code,
        contentCheck.message,
        contentCheck.details
      );
    }

    const result = await botIpcClient.call(
      'editBotMessage',
      { channelId, messageId, content: contentCheck.content },
      { timeoutMs: 8000 }
    );
    if (!result.ok) {
      await auditService
        .logEvent({
          actor: session.sub,
          action: 'discord.message_edit',
          target: `${channelId}/${messageId}`,
          status: 'failed',
          details: { channelId, messageId, code: result.code },
        })
        .catch(() => {});
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'discord.message_edit',
        target: `${channelId}/${messageId}`,
        status: 'ok',
        details: {
          channelId,
          messageId,
          contentLength: contentCheck.content.length,
          contentPreview: buildSafeAuditPreview(contentCheck.content, runtimeConfig),
        },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleSendChannelMessage(req, res, { session, params }) {
    const channelId = String(params.channelId || '').trim();
    if (!SAFE_ID_RE.test(channelId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format channelId tidak valid.', {
        field: 'channelId',
      });
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const contentCheck = validateContentInput(body.content, MAX_DISCORD_MESSAGE_CHARS);
    if (!contentCheck.ok) {
      return sendJsonError(
        res,
        400,
        contentCheck.code,
        contentCheck.message,
        contentCheck.details
      );
    }

    let replyToMessageId = null;
    if (
      body.replyToMessageId !== undefined &&
      body.replyToMessageId !== null &&
      String(body.replyToMessageId).trim() !== ''
    ) {
      if (
        typeof body.replyToMessageId !== 'string' ||
        !SNOWFLAKE_RE.test(body.replyToMessageId.trim())
      ) {
        return sendJsonError(
          res,
          400,
          'VALIDATION_ERROR',
          'replyToMessageId harus berupa ID pesan Discord 17-20 digit.',
          { field: 'replyToMessageId' }
        );
      }
      replyToMessageId = body.replyToMessageId.trim();
    }

    const result = await botIpcClient.call(
      'sendBotMessage',
      { channelId, content: contentCheck.content, replyToMessageId },
      { timeoutMs: 8000 }
    );
    if (!result.ok) {
      await auditService
        .logEvent({
          actor: session.sub,
          action: 'discord.message_send',
          target: channelId,
          status: 'failed',
          details: { channelId, replyToMessageId, code: result.code },
        })
        .catch(() => {});
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    const sentId = result.data?.message?.id || null;
    await auditService
      .logEvent({
        actor: session.sub,
        action: 'discord.message_send',
        target: sentId ? `${channelId}/${sentId}` : channelId,
        status: 'ok',
        details: {
          channelId,
          messageId: sentId,
          replyToMessageId,
          contentLength: contentCheck.content.length,
          contentPreview: buildSafeAuditPreview(contentCheck.content, runtimeConfig),
        },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data, 201);
  }

  async function handleDeleteChannelMessage(req, res, { session, params }) {
    const channelId = String(params.channelId || '').trim();
    if (!SAFE_ID_RE.test(channelId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format channelId tidak valid.', {
        field: 'channelId',
      });
    }

    const messageId = String(params.messageId || '').trim();
    if (!SAFE_ID_RE.test(messageId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format messageId tidak valid.', {
        field: 'messageId',
      });
    }

    const result = await botIpcClient.call(
      'deleteBotMessage',
      { channelId, messageId },
      { timeoutMs: 8000 }
    );
    if (!result.ok) {
      await auditService
        .logEvent({
          actor: session.sub,
          action: 'discord.message_delete',
          target: `${channelId}/${messageId}`,
          status: 'failed',
          details: { channelId, messageId, code: result.code },
        })
        .catch(() => {});
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'discord.message_delete',
        target: `${channelId}/${messageId}`,
        status: 'ok',
        details: { channelId, messageId },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleGetRuntimeHistory(req, res, { url }) {
    const rawChannelId = url.searchParams.get('channelId');
    const channelId =
      rawChannelId !== null && rawChannelId.trim() !== '' ? rawChannelId.trim() : null;
    if (channelId && !SAFE_ID_RE.test(channelId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format channelId tidak valid.', {
        field: 'channelId',
      });
    }

    const result = await botIpcClient.call(
      'getRuntimeHistory',
      { channelId },
      { timeoutMs: 3000 }
    );
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleUpdateRuntimeHistory(req, res, { session, params }) {
    const channelId = String(params.channelId || '').trim();
    if (!SAFE_ID_RE.test(channelId)) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Format channelId tidak valid.', {
        field: 'channelId',
      });
    }

    const rawIndex = String(params.index ?? '').trim();
    if (!/^\d+$/.test(rawIndex)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Parameter index harus berupa bilangan bulat non-negatif.',
        { field: 'index' }
      );
    }
    const index = Number.parseInt(rawIndex, 10);
    if (!Number.isSafeInteger(index) || index < 0) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Parameter index harus berupa bilangan bulat non-negatif.',
        { field: 'index' }
      );
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const contentCheck = validateContentInput(body.content, MAX_HISTORY_EDIT_CHARS);
    if (!contentCheck.ok) {
      return sendJsonError(
        res,
        400,
        contentCheck.code,
        contentCheck.message,
        contentCheck.details
      );
    }

    const result = await botIpcClient.call(
      'updateRuntimeHistory',
      { channelId, index, content: contentCheck.content },
      { timeoutMs: 3000 }
    );
    if (!result.ok) {
      await auditService
        .logEvent({
          actor: session.sub,
          action: 'runtime.history_update',
          target: `${channelId}#${index}`,
          status: 'failed',
          details: { channelId, index, code: result.code },
        })
        .catch(() => {});
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'runtime.history_update',
        target: `${channelId}#${index}`,
        status: 'ok',
        details: {
          channelId,
          index,
          role: result.data?.updatedMessage?.role || null,
          contentLength: contentCheck.content.length,
          contentPreview: buildSafeAuditPreview(contentCheck.content, runtimeConfig),
        },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  async function handleGetLogs(req, res, { url }) {
    const source = url.searchParams.get('source') || 'bot';
    const type = url.searchParams.get('type') || 'all';
    const lines = url.searchParams.get('lines') || '200';

    const result = await processManager.readLogs({ source, type, lines });
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleStreamLogs(req, res, { url }) {
    const source = url.searchParams.get('source') || 'all';
    const type = url.searchParams.get('type') || 'all';
    const tail = url.searchParams.get('tail') || '30';
    await processManager.streamLogs(req, res, { source, type, tail });
  }

  return {
    handleOverview,
    handleBotControl,
    handleGetAudit,
    handleGetGuilds,
    handleGetGuildResources,
    handleGetGuildMembers,
    handleGetChannelMessages,
    handleEditChannelMessage,
    handleSendChannelMessage,
    handleDeleteChannelMessage,
    handleGetRuntimeMusic,
    handleRuntimeMusicAction,
    handleGetRuntimeHistory,
    handleUpdateRuntimeHistory,
    handleClearHistory,
    handleClearImageCooldown,
    handleGetLogs,
    handleStreamLogs,
  };
}
