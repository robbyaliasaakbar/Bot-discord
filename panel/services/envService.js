import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../../src/utils/fileLock.js';
import { computeSha256 } from '../../src/utils/jsonStore.js';

export const MASKED_SECRET_VALUE = '••••••••••••';

export const ENV_WHITELIST = [
  {
    key: 'DISCORD_TOKEN',
    group: 'discord',
    isSecret: true,
    required: true,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'OPENAI_BASE_URL',
    group: 'ai',
    isSecret: false,
    required: true,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'OPENAI_API_KEY',
    group: 'ai',
    isSecret: true,
    required: true,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'OPENAI_MODEL',
    group: 'ai',
    isSecret: false,
    required: true,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'OPENAI_IMAGE_BASE_URL',
    group: 'image',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'OPENAI_IMAGE_API_KEY',
    group: 'image',
    isSecret: true,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'OPENAI_IMAGE_MODEL',
    group: 'image',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'BOT_ADMIN_USER_IDS',
    group: 'access',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'ALLOWED_CHANNEL_IDS',
    group: 'access',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'ALLOWED_BOT_USER_IDS',
    group: 'access',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'SYSTEM_PROMPT_FILE',
    group: 'prompt',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'BOT_SYSTEM_PROMPT',
    group: 'prompt',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'MEMORY_MD_FILE',
    group: 'memory',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'MEMORY_JSON_FILE',
    group: 'memory',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'MAX_MEMORY_ENTRIES',
    group: 'memory',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'MAX_HISTORY_MESSAGES',
    group: 'chat',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'AI_TIMEOUT_MS',
    group: 'ai',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'IMAGE_COOLDOWN_SECONDS',
    group: 'image',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'YTDLP_PATH',
    group: 'music',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'FFMPEG_PATH',
    group: 'music',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: false,
  },
  {
    key: 'BOT_IPC_PATH',
    group: 'ipc',
    isSecret: false,
    required: false,
    requiresBotRestart: true,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_HOST',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_PORT',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_AUTH_MODE',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_REQUIRE_ORIGIN_SECRET',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_TRUST_PROXY',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_COOKIE_SECURE',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_SESSION_TTL_HOURS',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_BACKUP_RETENTION',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
  {
    key: 'PANEL_PUBLIC_URL',
    group: 'panel',
    isSecret: false,
    required: false,
    requiresBotRestart: false,
    requiresPanelRestart: true,
  },
];

export const ENV_WHITELIST_MAP = new Map(ENV_WHITELIST.map((item) => [item.key, item]));

export const PROTECTED_ENV_KEYS = new Set([
  'PANEL_PASSWORD_HASH',
  'PANEL_SESSION_SECRET',
  'PANEL_ORIGIN_SECRET',
  'PANEL_TOTP_SECRET',
  'PANEL_DISCORD_CLIENT_SECRET',
]);

export function isSecretEnvKey(key) {
  const meta = ENV_WHITELIST_MAP.get(key);
  if (meta?.isSecret) return true;
  if (PROTECTED_ENV_KEYS.has(key)) return true;
  return /(_TOKEN|_SECRET|_API_KEY|_PASSWORD_HASH)$/i.test(String(key || ''));
}

function parseEnvValueFromRaw(rawTail) {
  const trimmedStart = String(rawTail || '').trimStart();
  if (!trimmedStart) return '';

  const quote = trimmedStart[0];
  if (quote === '"' || quote === "'") {
    let result = '';
    let i = 1;
    while (i < trimmedStart.length) {
      const ch = trimmedStart[i];
      if (quote === '"' && ch === '\\' && i + 1 < trimmedStart.length) {
        const next = trimmedStart[i + 1];
        if (next === 'n') result += '\n';
        else if (next === 'r') result += '\r';
        else result += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        return result;
      }
      result += ch;
      i += 1;
    }
    return trimmedStart.slice(1).trimEnd();
  }

  // Nilai unquoted mengikuti aturan dotenv: tanda # memulai komentar inline
  const hashIdx = trimmedStart.indexOf('#');
  const rawValue = hashIdx !== -1 ? trimmedStart.slice(0, hashIdx) : trimmedStart;
  return rawValue.trim();
}

export function parseEnvDocument(rawText) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n');
  const lines = normalized.length === 0 ? [] : normalized.split('\n');
  const records = [];
  const values = new Map();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      records.push({ type: 'raw', raw: line });
      continue;
    }

    const match = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/);
    if (!match) {
      records.push({ type: 'raw', raw: line });
      continue;
    }

    const [, leading, key, equalsSep, tail] = match;
    const value = parseEnvValueFromRaw(tail);
    values.set(key, value);
    records.push({
      type: 'kv',
      raw: line,
      leading,
      key,
      equalsSep,
      value,
    });
  }

  return { records, values };
}

export function formatEnvValue(value) {
  const str = String(value ?? '');
  if (str === '') return '';
  const needsQuotes = /[\s#"'\`\\$]/.test(str);
  if (!needsQuotes) return str;
  const escaped = str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function applyEnvUpdatesToText(rawText, updatesMap) {
  const parsed = parseEnvDocument(rawText);
  const remainingKeys = new Set(updatesMap.keys());
  const outputLines = [];

  for (const rec of parsed.records) {
    if (rec.type === 'kv' && remainingKeys.has(rec.key)) {
      const nextVal = updatesMap.get(rec.key);
      remainingKeys.delete(rec.key);
      outputLines.push(`${rec.leading}${rec.key}=${formatEnvValue(nextVal)}`);
    } else {
      outputLines.push(rec.raw);
    }
  }

  // Hapus trailing baris kosong tunggal sebelum append key baru agar rapi
  while (outputLines.length > 0 && outputLines[outputLines.length - 1] === '' && remainingKeys.size > 0) {
    outputLines.pop();
  }

  for (const key of remainingKeys) {
    const nextVal = updatesMap.get(key);
    outputLines.push(`${key}=${formatEnvValue(nextVal)}`);
  }

  const joined = outputLines.join('\n').replace(/\n+$/, '');
  return joined ? `${joined}\n` : '';
}

export function maskEnvText(rawText) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      const match = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/);
      if (!match) return line;
      const [, leading, key, , tail] = match;
      if (!isSecretEnvKey(key)) return line;
      const parsedVal = parseEnvValueFromRaw(tail);
      return `${leading}${key}=${parsedVal ? MASKED_SECRET_VALUE : ''}`;
    })
    .join('\n');
}

async function writeFileAtomicSecure(targetPath, content, mode = 0o600) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  );
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode });
    await fs.chmod(tempPath, mode).catch(() => {});
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

function validateTypedEnvValue(key, val) {
  if (!val) return null;

  if (key === 'PANEL_PORT') {
    if (!/^\d+$/.test(val)) {
      return {
        code: 'INVALID_ENV_VALUE',
        message: 'PANEL_PORT harus berupa angka port antara 1 sampai 65535.',
        details: { key },
      };
    }
    const port = Number.parseInt(val, 10);
    if (port < 1 || port > 65535) {
      return {
        code: 'INVALID_ENV_VALUE',
        message: 'PANEL_PORT harus berada di rentang 1 sampai 65535.',
        details: { key },
      };
    }
  }

  if (
    key === 'PANEL_REQUIRE_ORIGIN_SECRET' ||
    key === 'PANEL_TRUST_PROXY' ||
    key === 'PANEL_COOKIE_SECURE'
  ) {
    if (!['true', 'false', '1', '0'].includes(val.toLowerCase())) {
      return {
        code: 'INVALID_ENV_VALUE',
        message: `${key} harus bernilai true atau false.`,
        details: { key },
      };
    }
  }

  if (key === 'PANEL_AUTH_MODE') {
    if (!['local', 'hybrid', 'discord_oauth2'].includes(val.toLowerCase())) {
      return {
        code: 'INVALID_ENV_VALUE',
        message: 'PANEL_AUTH_MODE harus salah satu dari local, hybrid, atau discord_oauth2.',
        details: { key },
      };
    }
  }

  return null;
}

export function createEnvService({ envFile, backupService = null } = {}) {
  if (!envFile) {
    throw new Error('createEnvService membutuhkan envFile.');
  }

  const resolvedPath = path.resolve(String(envFile));

  async function readRawUnlocked() {
    try {
      const [raw, stat] = await Promise.all([
        fs.readFile(resolvedPath, 'utf8'),
        fs.stat(resolvedPath),
      ]);
      return {
        exists: true,
        raw,
        sha256: computeSha256(raw),
        updatedAt: new Date(stat.mtimeMs).toISOString(),
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          exists: false,
          raw: '',
          sha256: computeSha256(''),
          updatedAt: null,
        };
      }
      throw err;
    }
  }

  function buildItems(valuesMap) {
    return ENV_WHITELIST.map((meta) => {
      const rawVal = valuesMap.get(meta.key) ?? '';
      const isSet = rawVal.length > 0;
      return {
        key: meta.key,
        group: meta.group,
        isSecret: meta.isSecret,
        required: meta.required,
        isSet,
        value: meta.isSecret ? null : rawVal,
        maskedValue: meta.isSecret ? (isSet ? MASKED_SECRET_VALUE : '') : rawVal,
        requiresBotRestart: meta.requiresBotRestart,
        requiresPanelRestart: meta.requiresPanelRestart,
      };
    });
  }

  async function getEnvState() {
    return withFileLock(resolvedPath, async () => {
      const file = await readRawUnlocked();
      const parsed = parseEnvDocument(file.raw);
      return {
        exists: file.exists,
        sha256: file.sha256,
        updatedAt: file.updatedAt,
        items: buildItems(parsed.values),
      };
    });
  }

  async function updateEnv(updates, { expectedHash = null } = {}) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Field updates harus berupa objek pasangan key-value .env.',
        details: { field: 'updates' },
      };
    }

    const validatedUpdates = new Map();

    for (const [rawKey, rawVal] of Object.entries(updates)) {
      const key = String(rawKey || '').trim();
      if (PROTECTED_ENV_KEYS.has(key)) {
        return {
          ok: false,
          status: 403,
          code: 'PROTECTED_ENV_KEY',
          message: `Variabel rahasia ${key} tidak boleh dibaca atau diubah melalui endpoint /api/env.`,
          details: { key },
        };
      }

      const meta = ENV_WHITELIST_MAP.get(key);
      if (!meta) {
        return {
          ok: false,
          status: 400,
          code: 'UNKNOWN_ENV_KEY',
          message: `Variabel "${key}" tidak termasuk dalam whitelist konfigurasi panel.`,
          details: { key },
        };
      }

      if (rawVal === undefined) {
        continue;
      }

      if (rawVal === null) {
        if (meta.isSecret) {
          // Null pada key secret berarti pertahankan nilai lama di .env
          continue;
        }
        return {
          ok: false,
          status: 400,
          code: 'INVALID_ENV_VALUE',
          message: `Nilai untuk ${key} harus berupa teks string.`,
          details: { key },
        };
      }

      if (typeof rawVal !== 'string' && typeof rawVal !== 'number' && typeof rawVal !== 'boolean') {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_ENV_VALUE',
          message: `Nilai untuk ${key} harus berupa teks string.`,
          details: { key },
        };
      }

      const strVal = String(rawVal);
      if (/[\r\n\0]/.test(strVal)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_ENV_VALUE',
          message: `Nilai untuk ${key} mengandung karakter terlarang (newline atau null byte).`,
          details: { key },
        };
      }

      const trimmedVal = strVal.trim();
      if (meta.required && trimmedVal === '') {
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_ERROR',
          message: `Variabel wajib ${key} tidak boleh dikosongkan.`,
          details: { key },
        };
      }

      const typeErr = validateTypedEnvValue(key, trimmedVal);
      if (typeErr) {
        return {
          ok: false,
          status: 400,
          ...typeErr,
        };
      }

      validatedUpdates.set(key, trimmedVal);
    }

    return withFileLock(resolvedPath, async () => {
      const current = await readRawUnlocked();
      if (
        expectedHash !== undefined &&
        expectedHash !== null &&
        expectedHash !== '' &&
        expectedHash !== current.sha256
      ) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT_MODIFIED',
          message: 'File .env sudah berubah di disk sejak terakhir kali dimuat.',
          details: {
            currentHash: current.sha256,
            serverUpdatedAt: current.updatedAt,
          },
        };
      }

      const parsedBefore = parseEnvDocument(current.raw);
      const changedKeys = [];
      for (const [key, nextVal] of validatedUpdates.entries()) {
        const prevVal = parsedBefore.values.get(key) ?? '';
        if (prevVal !== nextVal) {
          changedKeys.push(key);
        }
      }

      if (validatedUpdates.size === 0 || (current.exists && changedKeys.length === 0)) {
        return {
          ok: true,
          sha256: current.sha256,
          updatedAt: current.updatedAt,
          backupId: null,
          requiresBotRestart: false,
          requiresPanelRestart: false,
          changedKeys: [],
          items: buildItems(parsedBefore.values),
        };
      }

      const nextRaw = applyEnvUpdatesToText(current.raw, validatedUpdates);
      let backupId = null;
      if (backupService && current.exists && current.raw !== nextRaw) {
        backupId = await backupService.createSnapshot('env', current.raw);
      }

      await writeFileAtomicSecure(resolvedPath, nextRaw, 0o600);
      const stat = await fs.stat(resolvedPath);
      const nextParsed = parseEnvDocument(nextRaw);

      let requiresBotRestart = false;
      let requiresPanelRestart = false;
      for (const key of changedKeys) {
        const meta = ENV_WHITELIST_MAP.get(key);
        if (meta?.requiresBotRestart) requiresBotRestart = true;
        if (meta?.requiresPanelRestart) requiresPanelRestart = true;
      }

      return {
        ok: true,
        sha256: computeSha256(nextRaw),
        updatedAt: new Date(stat.mtimeMs).toISOString(),
        backupId,
        requiresBotRestart,
        requiresPanelRestart,
        changedKeys,
        items: buildItems(nextParsed.values),
      };
    });
  }

  /**
   * Mutasi internal khusus CLI / change-password untuk PANEL_PASSWORD_HASH & PANEL_SESSION_SECRET.
   */
  async function setInternalKeys(updatesObj) {
    const updatesMap = new Map();
    for (const [key, value] of Object.entries(updatesObj || {})) {
      const str = String(value ?? '');
      if (/[\r\n\0]/.test(str)) {
        throw new Error(`Nilai ${key} mengandung karakter baris baru atau null byte.`);
      }
      updatesMap.set(key, str);
    }

    return withFileLock(resolvedPath, async () => {
      const current = await readRawUnlocked();
      const parsedBefore = parseEnvDocument(current.raw);
      const nextRaw = applyEnvUpdatesToText(current.raw, updatesMap);

      let backupId = null;
      if (backupService && current.exists && current.raw !== nextRaw) {
        backupId = await backupService.createSnapshot('env', current.raw);
      }

      await writeFileAtomicSecure(resolvedPath, nextRaw, 0o600);
      const stat = await fs.stat(resolvedPath);
      const parsedAfter = parseEnvDocument(nextRaw);

      return {
        ok: true,
        sha256: computeSha256(nextRaw),
        updatedAt: new Date(stat.mtimeMs).toISOString(),
        backupId,
        hadSessionSecret: Boolean(parsedBefore.values.get('PANEL_SESSION_SECRET')),
        hasSessionSecret: Boolean(parsedAfter.values.get('PANEL_SESSION_SECRET')),
      };
    });
  }

  async function readRawValues() {
    return withFileLock(resolvedPath, async () => {
      const current = await readRawUnlocked();
      const parsed = parseEnvDocument(current.raw);
      return {
        exists: current.exists,
        values: parsed.values,
      };
    });
  }

  return {
    filePath: resolvedPath,
    getEnvState,
    updateEnv,
    setInternalKeys,
    readRawValues,
    maskEnvText,
  };
}
