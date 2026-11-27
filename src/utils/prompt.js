import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_SYSTEM_PROMPT =
  'Kamu adalah Aisyah, wanita berusia 24 tahun yang cantik, berkelas, tegas, dan menggoda, serta bertugas sebagai administrator server Discord, bukan bot atau AI. Jawab dengan bahasa yang sama dengan lawan bicara secara elegan, ringkas, dan natural, tanpa emoji, tanpa em dash, tanpa tanda hubung selain kata ulang dan bullet list, tanpa titik koma, serta tanpa tanda tambah.';

function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

export function createPromptLoader({ filePath, fallbackPrompt = DEFAULT_SYSTEM_PROMPT }) {
  let currentFallback = String(fallbackPrompt || '').trim() || DEFAULT_SYSTEM_PROMPT;
  let lastMtimeMs = null;
  let lastSize = null;
  let lastSha256 = null;
  let lastUpdatedAt = null;
  let cachedText = null;
  let cachedSource = 'fallback';
  let fallbackChangedFlag = false;

  function setFallbackPrompt(nextFallback) {
    const normalized = String(nextFallback || '').trim() || DEFAULT_SYSTEM_PROMPT;
    if (normalized !== currentFallback) {
      currentFallback = normalized;
      if (cachedSource === 'fallback') {
        fallbackChangedFlag = true;
      }
    }
    return currentFallback;
  }

  function getFallbackPrompt() {
    return currentFallback;
  }

  async function load() {
    const previousText = cachedText;
    const previousSource = cachedSource;

    try {
      const stat = await fs.stat(filePath);

      if (
        cachedText !== null &&
        stat.mtimeMs === lastMtimeMs &&
        stat.size === lastSize
      ) {
        if (cachedSource === 'file') {
          return {
            text: cachedText,
            source: 'file',
            filePath,
            changed: false,
            sha256: lastSha256,
            sizeBytes: lastSize,
            updatedAt: lastUpdatedAt,
          };
        }

        const changed = fallbackChangedFlag || cachedText !== currentFallback;
        cachedText = currentFallback;
        fallbackChangedFlag = false;
        return {
          text: currentFallback,
          source: 'fallback',
          filePath,
          changed,
          sha256: lastSha256 ?? sha256Hex(''),
          sizeBytes: lastSize,
          updatedAt: lastUpdatedAt,
        };
      }

      const raw = await fs.readFile(filePath, 'utf8');
      const trimmed = raw.trim();
      const fileSha256 = sha256Hex(raw);
      const updatedAt = new Date(stat.mtimeMs).toISOString();

      lastMtimeMs = stat.mtimeMs;
      lastSize = stat.size;
      lastSha256 = fileSha256;
      lastUpdatedAt = updatedAt;

      if (trimmed) {
        cachedText = trimmed;
        cachedSource = 'file';
        fallbackChangedFlag = false;
        return {
          text: trimmed,
          source: 'file',
          filePath,
          changed: previousText !== null && previousText !== trimmed,
          sha256: fileSha256,
          sizeBytes: stat.size,
          updatedAt,
        };
      }

      const changed = previousSource === 'file' || (previousText !== null && previousText !== currentFallback);
      cachedText = currentFallback;
      cachedSource = 'fallback';
      fallbackChangedFlag = false;
      return {
        text: currentFallback,
        source: 'fallback',
        filePath,
        changed,
        sha256: fileSha256,
        sizeBytes: stat.size,
        updatedAt,
      };
    } catch {
      lastMtimeMs = null;
      lastSize = null;
      lastSha256 = null;
      lastUpdatedAt = null;
      const changed = previousSource === 'file' || (previousText !== null && previousText !== currentFallback);
      cachedText = currentFallback;
      cachedSource = 'fallback';
      fallbackChangedFlag = false;
      return {
        text: currentFallback,
        source: 'fallback',
        filePath,
        changed,
        sha256: sha256Hex(currentFallback),
        sizeBytes: Buffer.byteLength(currentFallback, 'utf8'),
        updatedAt: null,
      };
    }
  }

  function displayPath() {
    const rel = path.relative(process.cwd(), filePath);
    return rel && !rel.startsWith('..') ? rel : filePath;
  }

  return {
    load,
    displayPath,
    setFallbackPrompt,
    getFallbackPrompt,
    filePath,
  };
}
