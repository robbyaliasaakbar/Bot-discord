import path from 'node:path';
import {
  FALLBACK_SYSTEM_PROMPT,
  loadConfig,
  parseBooleanFlag,
  parseIdSet,
  parseNonNegativeInt,
  parsePositiveInt,
  projectRoot,
} from '../src/config.js';

const VALID_AUTH_MODES = new Set(['local', 'hybrid', 'discord_oauth2']);

function normalizeIdSet(value, fallbackSet) {
  if (value instanceof Set) {
    return new Set([...value].map((id) => String(id || '').trim()).filter(Boolean));
  }
  if (Array.isArray(value)) {
    return new Set(value.map((id) => String(id || '').trim()).filter(Boolean));
  }
  if (typeof value === 'string') {
    return parseIdSet(value);
  }
  return new Set([...(fallbackSet || [])]);
}

function normalizeAuthMode(value) {
  const normalized = String(value || 'local').trim().toLowerCase();
  return VALID_AUTH_MODES.has(normalized) ? normalized : 'local';
}

export function createPanelRuntimeConfig(overrides = {}, env = process.env) {
  const base = loadConfig(env, { cwd: overrides.rootDir || projectRoot });
  const hasCustomRoot = Boolean(overrides.rootDir);
  const rootDir = hasCustomRoot ? path.resolve(String(overrides.rootDir)) : base.projectRoot;

  const resolveFromRoot = (explicitPath, ...segments) => {
    if (explicitPath !== undefined && explicitPath !== null && String(explicitPath).trim() !== '') {
      return path.resolve(rootDir, String(explicitPath));
    }
    return path.join(rootDir, ...segments);
  };

  const envFile =
    overrides.envFile !== undefined
      ? path.resolve(rootDir, String(overrides.envFile))
      : hasCustomRoot
        ? path.join(rootDir, '.env')
        : base.envFile;

  const promptFile =
    overrides.promptFile !== undefined || overrides.systemPromptFile !== undefined
      ? path.resolve(rootDir, String(overrides.promptFile ?? overrides.systemPromptFile))
      : hasCustomRoot
        ? path.join(rootDir, 'prompt.md')
        : base.systemPromptFile;

  const memoryMdFile =
    overrides.memoryMdFile !== undefined
      ? path.resolve(rootDir, String(overrides.memoryMdFile))
      : hasCustomRoot
        ? path.join(rootDir, 'memory.md')
        : base.memoryMdFile;

  const memoryJsonFile =
    overrides.memoryJsonFile !== undefined
      ? path.resolve(rootDir, String(overrides.memoryJsonFile))
      : hasCustomRoot
        ? path.join(rootDir, 'data', 'memory.json')
        : base.memoryJsonFile;

  const permissionsJsonFile =
    overrides.permissionsJsonFile !== undefined
      ? path.resolve(rootDir, String(overrides.permissionsJsonFile))
      : hasCustomRoot
        ? path.join(rootDir, 'data', 'permissions.json')
        : base.permissionsJsonFile;

  const settingsJsonFile =
    overrides.settingsJsonFile !== undefined
      ? path.resolve(rootDir, String(overrides.settingsJsonFile))
      : hasCustomRoot
        ? path.join(rootDir, 'data', 'settings.json')
        : base.settingsJsonFile;

  const backupsDir =
    overrides.backupsDir !== undefined
      ? path.resolve(rootDir, String(overrides.backupsDir))
      : hasCustomRoot
        ? path.join(rootDir, 'data', 'backups')
        : base.backupsDir;

  const logsDir =
    overrides.logsDir !== undefined
      ? path.resolve(rootDir, String(overrides.logsDir))
      : hasCustomRoot
        ? path.join(rootDir, 'logs')
        : base.logsDir;

  const auditLogFile = resolveFromRoot(
    overrides.auditLogFile ?? env.PANEL_AUDIT_LOG_FILE,
    'data',
    'panel-audit.log'
  );

  const botIpcPath =
    overrides.botIpcPath !== undefined
      ? path.resolve(rootDir, String(overrides.botIpcPath))
      : hasCustomRoot
        ? path.join(rootDir, 'data', 'runtime', 'bot-ipc.sock')
        : base.botIpcPath;

  const publicDir =
    overrides.publicDir !== undefined
      ? path.resolve(rootDir, String(overrides.publicDir))
      : env.PANEL_PUBLIC_DIR
        ? path.resolve(projectRoot, String(env.PANEL_PUBLIC_DIR))
        : path.join(projectRoot, 'panel', 'public');

  const panelHost = String(overrides.panelHost ?? base.panelHost ?? '127.0.0.1').trim() || '127.0.0.1';
  const rawPort = overrides.panelPort !== undefined ? Number(overrides.panelPort) : base.panelPort;
  const panelPort = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 3100;

  const panelAuthMode = normalizeAuthMode(
    overrides.panelAuthMode ?? overrides.authMode ?? env.PANEL_AUTH_MODE ?? 'local'
  );
  const panelPasswordHash = String(overrides.panelPasswordHash ?? base.panelPasswordHash ?? '').trim();
  const panelSessionSecret = String(overrides.panelSessionSecret ?? base.panelSessionSecret ?? '').trim();
  const panelTotpSecret = String(overrides.panelTotpSecret ?? base.panelTotpSecret ?? '').trim();
  const panelRequireOriginSecret =
    overrides.panelRequireOriginSecret !== undefined
      ? Boolean(overrides.panelRequireOriginSecret)
      : base.panelRequireOriginSecret;
  const panelOriginSecret = String(overrides.panelOriginSecret ?? base.panelOriginSecret ?? '').trim();
  const panelPublicUrl = String(overrides.panelPublicUrl ?? base.panelPublicUrl ?? '').trim();
  const panelDiscordClientId = String(
    overrides.panelDiscordClientId ?? base.panelDiscordClientId ?? ''
  ).trim();
  const panelDiscordClientSecret = String(
    overrides.panelDiscordClientSecret ?? base.panelDiscordClientSecret ?? ''
  ).trim();
  const panelDiscordRedirectUri = String(
    overrides.panelDiscordRedirectUri ?? base.panelDiscordRedirectUri ?? ''
  ).trim();

  const panelTrustProxy =
    overrides.panelTrustProxy !== undefined
      ? Boolean(overrides.panelTrustProxy)
      : overrides.trustProxy !== undefined
        ? Boolean(overrides.trustProxy)
        : parseBooleanFlag(env.PANEL_TRUST_PROXY, false);

  const panelCookieSecure =
    overrides.panelCookieSecure !== undefined
      ? Boolean(overrides.panelCookieSecure)
      : base.panelCookieSecure;

  const panelSessionTtlHours = parsePositiveInt(
    overrides.panelSessionTtlHours,
    base.panelSessionTtlHours || 12
  );
  const panelBackupRetention = parsePositiveInt(
    overrides.panelBackupRetention,
    base.panelBackupRetention || 20
  );

  const oauth2Enabled = Boolean(
    panelDiscordClientId &&
      panelDiscordClientSecret &&
      panelDiscordRedirectUri &&
      (panelAuthMode === 'hybrid' || panelAuthMode === 'discord_oauth2')
  );

  return {
    projectRoot: base.projectRoot,
    rootDir,
    envFile,
    promptFile,
    systemPromptFile: promptFile,
    memoryMdFile,
    memoryJsonFile,
    permissionsJsonFile,
    settingsJsonFile,
    backupsDir,
    logsDir,
    auditLogFile,
    botIpcPath,
    publicDir,
    botScriptPath: overrides.botScriptPath
      ? path.resolve(rootDir, String(overrides.botScriptPath))
      : path.join(base.projectRoot, 'src', 'index.js'),
    pm2AppName: String(overrides.pm2AppName || 'discord-ai-bot').trim(),
    panelAppName: String(overrides.panelAppName || 'aisyah-panel').trim(),

    discordToken: overrides.discordToken ?? base.discordToken,
    openaiBaseUrl: overrides.openaiBaseUrl ?? base.openaiBaseUrl,
    openaiApiKey: overrides.openaiApiKey ?? base.openaiApiKey,
    openaiModel: overrides.openaiModel ?? base.openaiModel,
    openaiImageBaseUrl: overrides.openaiImageBaseUrl ?? base.openaiImageBaseUrl,
    openaiImageApiKey: overrides.openaiImageApiKey ?? base.openaiImageApiKey,
    openaiImageModel: overrides.openaiImageModel ?? base.openaiImageModel,
    imageCooldownMs: overrides.imageCooldownMs ?? base.imageCooldownMs,
    systemPrompt: overrides.systemPrompt ?? base.systemPrompt,
    maxMemoryEntries: overrides.maxMemoryEntries ?? base.maxMemoryEntries,
    maxHistoryMessages: overrides.maxHistoryMessages ?? base.maxHistoryMessages,
    aiTimeoutMs: overrides.aiTimeoutMs ?? base.aiTimeoutMs,
    allowedChannelIds: normalizeIdSet(overrides.allowedChannelIds, base.allowedChannelIds),
    allowedBotUserIds: normalizeIdSet(overrides.allowedBotUserIds, base.allowedBotUserIds),
    botAdminUserIds: normalizeIdSet(overrides.botAdminUserIds, base.botAdminUserIds),

    panelHost,
    panelPort,
    panelAuthMode,
    oauth2Enabled,
    panelPasswordHash,
    panelSessionSecret,
    panelTotpSecret,
    panelRequireOriginSecret,
    panelOriginSecret,
    panelPublicUrl,
    panelDiscordClientId,
    panelDiscordClientSecret,
    panelDiscordRedirectUri,
    panelTrustProxy,
    panelCookieSecure,
    panelSessionTtlHours,
    panelBackupRetention,
  };
}

function readEnvEntry(envValues, key) {
  if (!envValues) return { has: false, value: undefined };
  if (envValues instanceof Map) {
    return envValues.has(key)
      ? { has: true, value: envValues.get(key) }
      : { has: false, value: undefined };
  }
  if (typeof envValues === 'object' && Object.prototype.hasOwnProperty.call(envValues, key)) {
    return { has: true, value: envValues[key] };
  }
  return { has: false, value: undefined };
}

function replaceIdSetInPlace(targetSet, nextSet) {
  if (targetSet instanceof Set) {
    targetSet.clear();
    for (const id of nextSet) {
      targetSet.add(id);
    }
    return targetSet;
  }
  return nextSet;
}

export function syncRuntimeConfigFromEnv(runtimeConfig, envValues) {
  if (!runtimeConfig || !envValues) {
    return runtimeConfig;
  }

  const prevOpenaiBaseUrl = runtimeConfig.openaiBaseUrl;
  const prevOpenaiApiKey = runtimeConfig.openaiApiKey;
  const prevOpenaiModel = runtimeConfig.openaiModel;

  const botAdmins = readEnvEntry(envValues, 'BOT_ADMIN_USER_IDS');
  if (botAdmins.has) {
    runtimeConfig.botAdminUserIds = replaceIdSetInPlace(
      runtimeConfig.botAdminUserIds,
      parseIdSet(botAdmins.value)
    );
  }

  const allowedChannels = readEnvEntry(envValues, 'ALLOWED_CHANNEL_IDS');
  if (allowedChannels.has) {
    runtimeConfig.allowedChannelIds = replaceIdSetInPlace(
      runtimeConfig.allowedChannelIds,
      parseIdSet(allowedChannels.value)
    );
  }

  const allowedBots = readEnvEntry(envValues, 'ALLOWED_BOT_USER_IDS');
  if (allowedBots.has) {
    runtimeConfig.allowedBotUserIds = replaceIdSetInPlace(
      runtimeConfig.allowedBotUserIds,
      parseIdSet(allowedBots.value)
    );
  }

  const discordToken = readEnvEntry(envValues, 'DISCORD_TOKEN');
  if (discordToken.has) {
    runtimeConfig.discordToken = String(discordToken.value ?? '').trim();
  }

  const openaiBaseUrl = readEnvEntry(envValues, 'OPENAI_BASE_URL');
  if (openaiBaseUrl.has) {
    runtimeConfig.openaiBaseUrl = String(openaiBaseUrl.value ?? '').trim().replace(/\/+$/, '');
  }

  const openaiApiKey = readEnvEntry(envValues, 'OPENAI_API_KEY');
  if (openaiApiKey.has) {
    runtimeConfig.openaiApiKey = String(openaiApiKey.value ?? '').trim();
  }

  const openaiModel = readEnvEntry(envValues, 'OPENAI_MODEL');
  if (openaiModel.has) {
    runtimeConfig.openaiModel = String(openaiModel.value ?? '').trim();
  }

  const openaiImageBaseUrl = readEnvEntry(envValues, 'OPENAI_IMAGE_BASE_URL');
  if (openaiImageBaseUrl.has) {
    const rawImgBase = String(openaiImageBaseUrl.value ?? '').trim();
    runtimeConfig.openaiImageBaseUrl = (rawImgBase || runtimeConfig.openaiBaseUrl || '').replace(
      /\/+$/,
      ''
    );
  } else if (
    openaiBaseUrl.has &&
    (!runtimeConfig.openaiImageBaseUrl || runtimeConfig.openaiImageBaseUrl === prevOpenaiBaseUrl)
  ) {
    runtimeConfig.openaiImageBaseUrl = runtimeConfig.openaiBaseUrl || '';
  }

  const openaiImageApiKey = readEnvEntry(envValues, 'OPENAI_IMAGE_API_KEY');
  if (openaiImageApiKey.has) {
    const rawImgKey = String(openaiImageApiKey.value ?? '').trim();
    runtimeConfig.openaiImageApiKey = rawImgKey || runtimeConfig.openaiApiKey || '';
  } else if (
    openaiApiKey.has &&
    (!runtimeConfig.openaiImageApiKey || runtimeConfig.openaiImageApiKey === prevOpenaiApiKey)
  ) {
    runtimeConfig.openaiImageApiKey = runtimeConfig.openaiApiKey || '';
  }

  const openaiImageModel = readEnvEntry(envValues, 'OPENAI_IMAGE_MODEL');
  if (openaiImageModel.has) {
    const rawImgModel = String(openaiImageModel.value ?? '').trim();
    runtimeConfig.openaiImageModel = rawImgModel || runtimeConfig.openaiModel || '';
  } else if (
    openaiModel.has &&
    (!runtimeConfig.openaiImageModel || runtimeConfig.openaiImageModel === prevOpenaiModel)
  ) {
    runtimeConfig.openaiImageModel = runtimeConfig.openaiModel || '';
  }

  const systemPrompt = readEnvEntry(envValues, 'BOT_SYSTEM_PROMPT');
  if (systemPrompt.has) {
    runtimeConfig.systemPrompt = String(systemPrompt.value ?? '').trim() || FALLBACK_SYSTEM_PROMPT;
  }

  const imageCooldown = readEnvEntry(envValues, 'IMAGE_COOLDOWN_SECONDS');
  if (imageCooldown.has) {
    runtimeConfig.imageCooldownMs = parseNonNegativeInt(imageCooldown.value, 60) * 1000;
  }

  const maxMemoryEntries = readEnvEntry(envValues, 'MAX_MEMORY_ENTRIES');
  if (maxMemoryEntries.has) {
    runtimeConfig.maxMemoryEntries = parsePositiveInt(maxMemoryEntries.value, 100);
  }

  const maxHistoryMessages = readEnvEntry(envValues, 'MAX_HISTORY_MESSAGES');
  if (maxHistoryMessages.has) {
    runtimeConfig.maxHistoryMessages = parseNonNegativeInt(maxHistoryMessages.value, 10);
  }

  const aiTimeoutMs = readEnvEntry(envValues, 'AI_TIMEOUT_MS');
  if (aiTimeoutMs.has) {
    runtimeConfig.aiTimeoutMs = parsePositiveInt(aiTimeoutMs.value, 60000);
  }

  return runtimeConfig;
}
