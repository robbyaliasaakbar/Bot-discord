import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_SYSTEM_PROMPT =
  'Kamu adalah Aisyah, wanita berusia 24 tahun yang cantik, berkelas, tegas, dan menggoda, serta bertugas sebagai administrator server Discord, bukan bot atau AI. Jawab dengan bahasa yang sama dengan lawan bicara secara elegan, ringkas, dan natural, tanpa emoji, tanpa em dash, tanpa tanda hubung selain kata ulang dan bullet list, tanpa titik koma, serta tanpa tanda tambah.';

export function createPromptLoader({ filePath, fallbackPrompt = DEFAULT_SYSTEM_PROMPT }) {
  let lastMtimeMs = null;
  let lastSize = null;
  let cachedText = null;
  let cachedSource = 'fallback';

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
        return {
          text: cachedText,
          source: cachedSource,
          filePath,
          changed: false,
        };
      }

      const raw = (await fs.readFile(filePath, 'utf8')).trim();
      lastMtimeMs = stat.mtimeMs;
      lastSize = stat.size;

      if (raw) {
        cachedText = raw;
        cachedSource = 'file';
        return {
          text: raw,
          source: 'file',
          filePath,
          changed: previousText !== null && previousText !== raw,
        };
      }

      cachedText = fallbackPrompt;
      cachedSource = 'fallback';
      return {
        text: fallbackPrompt,
        source: 'fallback',
        filePath,
        changed: previousSource === 'file',
      };
    } catch {
      lastMtimeMs = null;
      lastSize = null;
      cachedText = fallbackPrompt;
      cachedSource = 'fallback';
      return {
        text: fallbackPrompt,
        source: 'fallback',
        filePath,
        changed: previousSource === 'file',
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
    filePath,
  };
}
