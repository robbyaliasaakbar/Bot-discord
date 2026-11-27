import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localYtdlpPath = path.join(projectRoot, 'bin', 'yt-dlp');

const requiredVars = [
  'DISCORD_TOKEN',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
];

const missingVars = requiredVars.filter((key) => !process.env[key]?.trim());

if (missingVars.length > 0) {
  console.error(
    `[Config Error] Variabel berikut belum diisi di file .env: ${missingVars.join(', ')}`
  );
  console.error('Salin .env.example menjadi .env lalu lengkapi nilainya terlebih dahulu.');
  process.exit(1);
}

function parseNonNegativeInt(value, fallback) {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 0) return fallback;
  return parsed;
}

function parsePositiveInt(value, fallback) {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseIdSet(rawValue) {
  return new Set(
    (rawValue || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  );
}

export const config = {
  discordToken: process.env.DISCORD_TOKEN.trim(),
  openaiBaseUrl: process.env.OPENAI_BASE_URL.trim().replace(/\/+$/, ''),
  openaiApiKey: process.env.OPENAI_API_KEY.trim(),
  openaiModel: process.env.OPENAI_MODEL.trim(),
  openaiImageBaseUrl: (
    process.env.OPENAI_IMAGE_BASE_URL?.trim() || process.env.OPENAI_BASE_URL.trim()
  ).replace(/\/+$/, ''),
  openaiImageApiKey:
    process.env.OPENAI_IMAGE_API_KEY?.trim() || process.env.OPENAI_API_KEY.trim(),
  openaiImageModel: process.env.OPENAI_IMAGE_MODEL?.trim() || process.env.OPENAI_MODEL.trim(),
  imageCooldownMs: parseNonNegativeInt(process.env.IMAGE_COOLDOWN_SECONDS, 60) * 1000,
  systemPrompt:
    process.env.BOT_SYSTEM_PROMPT?.trim() ||
    'Kamu adalah Aisyah, wanita berusia 24 tahun yang cantik, berkelas, tegas, dan menggoda, serta bertugas sebagai administrator server Discord, bukan bot atau AI. Jawab dengan bahasa yang sama dengan lawan bicara secara elegan, ringkas, dan natural, tanpa emoji, tanpa em dash, tanpa tanda hubung selain kata ulang dan bullet list, tanpa titik koma, serta tanpa tanda tambah.',
  systemPromptFile: process.env.SYSTEM_PROMPT_FILE?.trim()
    ? path.resolve(process.cwd(), process.env.SYSTEM_PROMPT_FILE.trim())
    : path.join(projectRoot, 'prompt.md'),
  memoryMdFile: process.env.MEMORY_MD_FILE?.trim()
    ? path.resolve(process.cwd(), process.env.MEMORY_MD_FILE.trim())
    : path.join(projectRoot, 'memory.md'),
  memoryJsonFile: process.env.MEMORY_JSON_FILE?.trim()
    ? path.resolve(process.cwd(), process.env.MEMORY_JSON_FILE.trim())
    : path.join(projectRoot, 'data', 'memory.json'),
  maxMemoryEntries: parsePositiveInt(process.env.MAX_MEMORY_ENTRIES, 100),
  ytdlpPath:
    process.env.YTDLP_PATH?.trim() || (fs.existsSync(localYtdlpPath) ? localYtdlpPath : 'yt-dlp'),
  ffmpegPath: process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
  maxHistoryMessages: parseNonNegativeInt(process.env.MAX_HISTORY_MESSAGES, 10),
  aiTimeoutMs: parsePositiveInt(process.env.AI_TIMEOUT_MS, 60000),
  allowedChannelIds: parseIdSet(process.env.ALLOWED_CHANNEL_IDS),
  botAdminUserIds: parseIdSet(process.env.BOT_ADMIN_USER_IDS),
};
