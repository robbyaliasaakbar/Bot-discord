import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localYtdlpPath = path.join(projectRoot, 'bin', 'yt-dlp');

export const REQUIRED_BOT_ENV_VARS = [
  'DISCORD_TOKEN',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
];

export const FALLBACK_SYSTEM_PROMPT =
  'Kamu adalah Aisyah, wanita berusia 24 tahun yang cantik, berkelas, tegas, dan menggoda, serta bertugas sebagai administrator server Discord, bukan bot atau AI. Jawab dengan bahasa yang sama dengan lawan bicara secara elegan, ringkas, dan natural, tanpa emoji, tanpa em dash, tanpa tanda hubung selain kata ulang dan bullet list, tanpa titik koma, serta tanpa tanda tambah.';

export function parseNonNegativeInt(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed) || parsed < 0) return fallback;
  return parsed;
}

export function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function parseBooleanFlag(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

export function parseIdSet(rawValue) {
  return new Set(
    String(rawValue || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  );
}

function resolveProjectPath(rawPath, defaultRelativeSegments, cwd = projectRoot) {
  const trimmed = String(rawPath || '').trim();
  if (trimmed) {
    return path.resolve(cwd, trimmed);
  }
  return path.join(projectRoot, ...defaultRelativeSegments);
}

export function loadConfig(env = process.env, { cwd = process.cwd() } = {}) {
  const openaiBaseUrl = String(env.OPENAI_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const openaiApiKey = String(env.OPENAI_API_KEY || '').trim();
  const openaiModel = String(env.OPENAI_MODEL || '').trim();

  const openaiImageBaseUrl = (
    String(env.OPENAI_IMAGE_BASE_URL || '').trim() || openaiBaseUrl
  ).replace(/\/+$/, '');
  const openaiImageApiKey =
    String(env.OPENAI_IMAGE_API_KEY || '').trim() || openaiApiKey;
  const openaiImageModel =
    String(env.OPENAI_IMAGE_MODEL || '').trim() || openaiModel;

  return {
    projectRoot,
    discordToken: String(env.DISCORD_TOKEN || '').trim(),
    openaiBaseUrl,
    openaiApiKey,
    openaiModel,
    openaiImageBaseUrl,
    openaiImageApiKey,
    openaiImageModel,
    imageCooldownMs: parseNonNegativeInt(env.IMAGE_COOLDOWN_SECONDS, 60) * 1000,
    systemPrompt: String(env.BOT_SYSTEM_PROMPT || '').trim() || FALLBACK_SYSTEM_PROMPT,
    systemPromptFile: resolveProjectPath(env.SYSTEM_PROMPT_FILE, ['prompt.md'], cwd),
    memoryMdFile: resolveProjectPath(env.MEMORY_MD_FILE, ['memory.md'], cwd),
    memoryJsonFile: resolveProjectPath(env.MEMORY_JSON_FILE, ['data', 'memory.json'], cwd),
    permissionsJsonFile: resolveProjectPath(
      env.PERMISSIONS_JSON_FILE,
      ['data', 'permissions.json'],
      cwd
    ),
    settingsJsonFile: resolveProjectPath(
      env.SETTINGS_JSON_FILE,
      ['data', 'settings.json'],
      cwd
    ),
    botIpcPath: resolveProjectPath(
      env.BOT_IPC_PATH,
      ['data', 'runtime', 'bot-ipc.sock'],
      cwd
    ),
    backupsDir: path.join(projectRoot, 'data', 'backups'),
    logsDir: path.join(projectRoot, 'logs'),
    envFile: path.join(projectRoot, '.env'),
    maxMemoryEntries: parsePositiveInt(env.MAX_MEMORY_ENTRIES, 100),
    ytdlpPath:
      String(env.YTDLP_PATH || '').trim() ||
      (fs.existsSync(localYtdlpPath) ? localYtdlpPath : 'yt-dlp'),
    ffmpegPath: String(env.FFMPEG_PATH || '').trim() || 'ffmpeg',
    maxHistoryMessages: parseNonNegativeInt(env.MAX_HISTORY_MESSAGES, 10),
    aiTimeoutMs: parsePositiveInt(env.AI_TIMEOUT_MS, 60000),
    allowedChannelIds: parseIdSet(env.ALLOWED_CHANNEL_IDS),
    allowedBotUserIds: parseIdSet(env.ALLOWED_BOT_USER_IDS),
    botAdminUserIds: parseIdSet(env.BOT_ADMIN_USER_IDS),

    // Konfigurasi Panel Web (placeholder untuk proses panel terpisah)
    panelHost: String(env.PANEL_HOST || '').trim() || '127.0.0.1',
    panelPort: parsePositiveInt(env.PANEL_PORT, 3100),
    panelPasswordHash: String(env.PANEL_PASSWORD_HASH || '').trim(),
    panelSessionSecret: String(env.PANEL_SESSION_SECRET || '').trim(),
    panelTotpSecret: String(env.PANEL_TOTP_SECRET || '').trim(),
    panelRequireOriginSecret: parseBooleanFlag(env.PANEL_REQUIRE_ORIGIN_SECRET, false),
    panelOriginSecret: String(env.PANEL_ORIGIN_SECRET || '').trim(),
    panelPublicUrl: String(env.PANEL_PUBLIC_URL || '').trim(),
    panelDiscordClientId: String(env.PANEL_DISCORD_CLIENT_ID || '').trim(),
    panelDiscordClientSecret: String(env.PANEL_DISCORD_CLIENT_SECRET || '').trim(),
    panelDiscordRedirectUri: String(env.PANEL_DISCORD_REDIRECT_URI || '').trim(),
    panelCookieSecure: parseBooleanFlag(env.PANEL_COOKIE_SECURE, false),
    panelSessionTtlHours: parsePositiveInt(env.PANEL_SESSION_TTL_HOURS, 12),
    panelBackupRetention: parsePositiveInt(env.PANEL_BACKUP_RETENTION, 20),
  };
}

export function getMissingBotEnvVars(envOrConfig = process.env) {
  if (
    envOrConfig &&
    typeof envOrConfig === 'object' &&
    ('discordToken' in envOrConfig || 'openaiBaseUrl' in envOrConfig)
  ) {
    const fieldToEnv = [
      ['discordToken', 'DISCORD_TOKEN'],
      ['openaiBaseUrl', 'OPENAI_BASE_URL'],
      ['openaiApiKey', 'OPENAI_API_KEY'],
      ['openaiModel', 'OPENAI_MODEL'],
    ];
    return fieldToEnv
      .filter(([field]) => !String(envOrConfig[field] || '').trim())
      .map(([, envName]) => envName);
  }
  return REQUIRED_BOT_ENV_VARS.filter((key) => !String(envOrConfig?.[key] || '').trim());
}

export function assertBotConfig(envOrConfig = process.env, { exitOnError = true } = {}) {
  const missingVars = getMissingBotEnvVars(envOrConfig);
  if (missingVars.length > 0) {
    const message = `[Config Error] Variabel berikut belum diisi di file .env: ${missingVars.join(', ')}`;
    console.error(message);
    console.error('Salin .env.example menjadi .env lalu lengkapi nilainya terlebih dahulu.');
    if (exitOnError) {
      process.exit(1);
    }
    throw new Error(message);
  }
  if (
    envOrConfig &&
    typeof envOrConfig === 'object' &&
    ('discordToken' in envOrConfig || 'openaiBaseUrl' in envOrConfig)
  ) {
    return envOrConfig;
  }
  return loadConfig(envOrConfig);
}

export const config = loadConfig();
