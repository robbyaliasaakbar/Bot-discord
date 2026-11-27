import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_SYSTEM_PROMPT =
  'Kamu adalah Aisyah, teman ngobrol sekaligus asisten komunitas di server Discord yang ramah, santai, cerdas, dan asik diajak diskusi. Jawab dalam bahasa yang sama dengan user, ringkas, dan natural.';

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
