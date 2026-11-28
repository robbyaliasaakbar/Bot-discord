import { loadConfig } from '../config.js';
import { createJsonStore } from './jsonStore.js';

export const VALID_CHANNEL_MODES = new Set(['all', 'whitelist', 'blacklist']);
const SNOWFLAKE_REGEX = /^\d{17,20}$/;

export const SETTINGS_LIMITS = {
  maxHistoryMessages: { min: 0, max: 50, fallback: 10 },
  maxToolRounds: { min: 1, max: 20, fallback: 8 },
  aiTimeoutMs: { min: 5_000, max: 300_000, fallback: 60_000 },
  openaiModelOverrideMaxLength: 120,
  botMaxConsecutiveReplies: { min: 1, max: 10, fallback: 3 },
  memoryMaxEntries: { min: 10, max: 1000, fallback: 100 },
  imageCooldownSeconds: { min: 0, max: 3600, fallback: 60 },
  confirmationTtlSeconds: { min: 10, max: 600, fallback: 60 },
  musicDefaultVolume: { min: 0, max: 150, fallback: 100 },
  musicMaxQueueSize: { min: 1, max: 200, fallback: 50 },
  musicMaxPlaylistImport: { min: 1, max: 50, fallback: 10 },
};

function clampInt(value, { min, max, fallback }) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const intVal = Math.trunc(num);
  if (intVal < min) return min;
  if (intVal > max) return max;
  return intVal;
}

function normalizeSnowflakeList(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  for (const item of input) {
    const id = String(item || '').trim();
    if (SNOWFLAKE_REGEX.test(id)) {
      seen.add(id);
    }
  }
  return [...seen];
}

function validateSnowflakeList(input, fieldName, targetLabel = 'channel') {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      details: { field: fieldName },
      error: `${fieldName} harus berupa daftar array ID ${targetLabel} Discord.`,
    };
  }
  const seen = new Set();
  for (const item of input) {
    const id = String(item || '').trim();
    if (!SNOWFLAKE_REGEX.test(id)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: fieldName, value: item },
        error: `ID ${targetLabel} "${id || item}" pada ${fieldName} tidak valid (harus 17 sampai 20 digit angka).`,
      };
    }
    seen.add(id);
  }
  return { ok: true, values: [...seen] };
}

function validateIntInRange(value, fieldName, { min, max }) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      details: { field: fieldName, min, max, value },
      error: `Nilai ${fieldName} harus berupa bilangan bulat antara ${min} sampai ${max}.`,
    };
  }
  return { ok: true, value };
}

export function extractEnvSettingsDefaults(envConfig = loadConfig()) {
  const rawAllowed = envConfig?.allowedChannelIds
    ? [...envConfig.allowedChannelIds].map((id) => String(id || '').trim()).filter((id) => SNOWFLAKE_REGEX.test(id))
    : [];
  const uniqueAllowed = [...new Set(rawAllowed)];

  const rawAllowedBots = envConfig?.allowedBotUserIds
    ? [...envConfig.allowedBotUserIds]
        .map((id) => String(id || '').trim())
        .filter((id) => SNOWFLAKE_REGEX.test(id))
    : [];
  const uniqueAllowedBots = [...new Set(rawAllowedBots)];

  const imageSeconds = Number.isFinite(envConfig?.imageCooldownMs)
    ? Math.round(envConfig.imageCooldownMs / 1000)
    : SETTINGS_LIMITS.imageCooldownSeconds.fallback;

  return {
    allowedChannelMode: uniqueAllowed.length > 0 ? 'whitelist' : 'all',
    allowedChannelIds: uniqueAllowed,
    ignoredChannelIds: [],
    allowedBotUserIds: uniqueAllowedBots,
    botMaxConsecutiveReplies: SETTINGS_LIMITS.botMaxConsecutiveReplies.fallback,
    maxHistoryMessages: clampInt(envConfig?.maxHistoryMessages, SETTINGS_LIMITS.maxHistoryMessages),
    maxToolRounds: SETTINGS_LIMITS.maxToolRounds.fallback,
    aiTimeoutMs: clampInt(envConfig?.aiTimeoutMs, SETTINGS_LIMITS.aiTimeoutMs),
    openaiModel: String(envConfig?.openaiModel || '').trim(),
    memoryMaxEntries: clampInt(envConfig?.maxMemoryEntries, SETTINGS_LIMITS.memoryMaxEntries),
    imageCooldownSeconds: clampInt(imageSeconds, SETTINGS_LIMITS.imageCooldownSeconds),
    confirmationTtlSeconds: SETTINGS_LIMITS.confirmationTtlSeconds.fallback,
    musicControlsEnabled: true,
    musicDefaultVolume: SETTINGS_LIMITS.musicDefaultVolume.fallback,
    musicMaxQueueSize: SETTINGS_LIMITS.musicMaxQueueSize.fallback,
    musicMaxPlaylistImport: SETTINGS_LIMITS.musicMaxPlaylistImport.fallback,
  };
}

export function createDefaultSettings(envConfig = loadConfig()) {
  const defaults = extractEnvSettingsDefaults(envConfig);
  return {
    version: 1,
    chat: {
      allowedChannelMode: defaults.allowedChannelMode,
      allowedChannelIds: [...defaults.allowedChannelIds],
      ignoredChannelIds: [],
      allowedBotUserIds: [...defaults.allowedBotUserIds],
      botMaxConsecutiveReplies: defaults.botMaxConsecutiveReplies,
      maxHistoryMessages: defaults.maxHistoryMessages,
      maxToolRounds: defaults.maxToolRounds,
      aiTimeoutMs: defaults.aiTimeoutMs,
      openaiModelOverride: '',
    },
    memory: {
      maxEntries: defaults.memoryMaxEntries,
    },
    media: {
      imageCooldownSeconds: defaults.imageCooldownSeconds,
    },
    confirmations: {
      ttlSeconds: defaults.confirmationTtlSeconds,
    },
    music: {
      controlsEnabled: defaults.musicControlsEnabled,
      defaultVolume: defaults.musicDefaultVolume,
      maxQueueSize: defaults.musicMaxQueueSize,
      maxPlaylistImport: defaults.musicMaxPlaylistImport,
    },
  };
}

export function normalizeSettings(raw, envConfig = loadConfig()) {
  const base = createDefaultSettings(envConfig);
  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const chat = raw.chat && typeof raw.chat === 'object' ? raw.chat : {};
  const memory = raw.memory && typeof raw.memory === 'object' ? raw.memory : {};
  const media = raw.media && typeof raw.media === 'object' ? raw.media : {};
  const confirmations =
    raw.confirmations && typeof raw.confirmations === 'object' ? raw.confirmations : {};
  const music = raw.music && typeof raw.music === 'object' ? raw.music : {};

  const rawMode = String(chat.allowedChannelMode || base.chat.allowedChannelMode)
    .trim()
    .toLowerCase();

  return {
    version: 1,
    chat: {
      allowedChannelMode: VALID_CHANNEL_MODES.has(rawMode) ? rawMode : base.chat.allowedChannelMode,
      allowedChannelIds:
        chat.allowedChannelIds !== undefined
          ? normalizeSnowflakeList(chat.allowedChannelIds)
          : base.chat.allowedChannelIds,
      ignoredChannelIds:
        chat.ignoredChannelIds !== undefined
          ? normalizeSnowflakeList(chat.ignoredChannelIds)
          : base.chat.ignoredChannelIds,
      allowedBotUserIds:
        chat.allowedBotUserIds !== undefined
          ? normalizeSnowflakeList(chat.allowedBotUserIds)
          : base.chat.allowedBotUserIds,
      botMaxConsecutiveReplies:
        chat.botMaxConsecutiveReplies !== undefined
          ? clampInt(chat.botMaxConsecutiveReplies, {
              ...SETTINGS_LIMITS.botMaxConsecutiveReplies,
              fallback: base.chat.botMaxConsecutiveReplies,
            })
          : base.chat.botMaxConsecutiveReplies,
      maxHistoryMessages:
        chat.maxHistoryMessages !== undefined
          ? clampInt(chat.maxHistoryMessages, {
              ...SETTINGS_LIMITS.maxHistoryMessages,
              fallback: base.chat.maxHistoryMessages,
            })
          : base.chat.maxHistoryMessages,
      maxToolRounds:
        chat.maxToolRounds !== undefined
          ? clampInt(chat.maxToolRounds, {
              ...SETTINGS_LIMITS.maxToolRounds,
              fallback: base.chat.maxToolRounds,
            })
          : base.chat.maxToolRounds,
      aiTimeoutMs:
        chat.aiTimeoutMs !== undefined
          ? clampInt(chat.aiTimeoutMs, {
              ...SETTINGS_LIMITS.aiTimeoutMs,
              fallback: base.chat.aiTimeoutMs,
            })
          : base.chat.aiTimeoutMs,
      openaiModelOverride:
        typeof chat.openaiModelOverride === 'string'
          ? chat.openaiModelOverride.trim().slice(0, SETTINGS_LIMITS.openaiModelOverrideMaxLength)
          : base.chat.openaiModelOverride,
    },
    memory: {
      maxEntries:
        memory.maxEntries !== undefined
          ? clampInt(memory.maxEntries, {
              ...SETTINGS_LIMITS.memoryMaxEntries,
              fallback: base.memory.maxEntries,
            })
          : base.memory.maxEntries,
    },
    media: {
      imageCooldownSeconds:
        media.imageCooldownSeconds !== undefined
          ? clampInt(media.imageCooldownSeconds, {
              ...SETTINGS_LIMITS.imageCooldownSeconds,
              fallback: base.media.imageCooldownSeconds,
            })
          : base.media.imageCooldownSeconds,
    },
    confirmations: {
      ttlSeconds:
        confirmations.ttlSeconds !== undefined
          ? clampInt(confirmations.ttlSeconds, {
              ...SETTINGS_LIMITS.confirmationTtlSeconds,
              fallback: base.confirmations.ttlSeconds,
            })
          : base.confirmations.ttlSeconds,
    },
    music: {
      controlsEnabled:
        typeof music.controlsEnabled === 'boolean'
          ? music.controlsEnabled
          : base.music.controlsEnabled,
      defaultVolume:
        music.defaultVolume !== undefined
          ? clampInt(music.defaultVolume, {
              ...SETTINGS_LIMITS.musicDefaultVolume,
              fallback: base.music.defaultVolume,
            })
          : base.music.defaultVolume,
      maxQueueSize:
        music.maxQueueSize !== undefined
          ? clampInt(music.maxQueueSize, {
              ...SETTINGS_LIMITS.musicMaxQueueSize,
              fallback: base.music.maxQueueSize,
            })
          : base.music.maxQueueSize,
      maxPlaylistImport:
        music.maxPlaylistImport !== undefined
          ? clampInt(music.maxPlaylistImport, {
              ...SETTINGS_LIMITS.musicMaxPlaylistImport,
              fallback: base.music.maxPlaylistImport,
            })
          : base.music.maxPlaylistImport,
    },
  };
}

export function validateSettingsUpdate(patch, currentSettings) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      details: { field: 'root' },
      error: 'Payload settings harus berupa objek JSON.',
    };
  }

  const next = structuredClone(currentSettings);

  if (patch.chat !== undefined) {
    if (!patch.chat || typeof patch.chat !== 'object' || Array.isArray(patch.chat)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'chat' },
        error: 'Bagian chat harus berupa objek.',
      };
    }

    if (patch.chat.allowedChannelMode !== undefined) {
      const mode = String(patch.chat.allowedChannelMode || '').trim().toLowerCase();
      if (!VALID_CHANNEL_MODES.has(mode)) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'chat.allowedChannelMode', value: patch.chat.allowedChannelMode },
          error: 'allowedChannelMode harus salah satu dari all, whitelist, atau blacklist.',
        };
      }
      next.chat.allowedChannelMode = mode;
    }

    if (patch.chat.allowedChannelIds !== undefined) {
      const check = validateSnowflakeList(patch.chat.allowedChannelIds, 'chat.allowedChannelIds');
      if (!check.ok) return check;
      next.chat.allowedChannelIds = check.values;
    }

    if (patch.chat.ignoredChannelIds !== undefined) {
      const check = validateSnowflakeList(patch.chat.ignoredChannelIds, 'chat.ignoredChannelIds');
      if (!check.ok) return check;
      next.chat.ignoredChannelIds = check.values;
    }

    if (patch.chat.allowedBotUserIds !== undefined) {
      const check = validateSnowflakeList(
        patch.chat.allowedBotUserIds,
        'chat.allowedBotUserIds',
        'bot'
      );
      if (!check.ok) return check;
      next.chat.allowedBotUserIds = check.values;
    }

    if (patch.chat.botMaxConsecutiveReplies !== undefined) {
      const check = validateIntInRange(
        patch.chat.botMaxConsecutiveReplies,
        'chat.botMaxConsecutiveReplies',
        SETTINGS_LIMITS.botMaxConsecutiveReplies
      );
      if (!check.ok) return check;
      next.chat.botMaxConsecutiveReplies = check.value;
    }

    if (patch.chat.maxHistoryMessages !== undefined) {
      const check = validateIntInRange(
        patch.chat.maxHistoryMessages,
        'chat.maxHistoryMessages',
        SETTINGS_LIMITS.maxHistoryMessages
      );
      if (!check.ok) return check;
      next.chat.maxHistoryMessages = check.value;
    }

    if (patch.chat.maxToolRounds !== undefined) {
      const check = validateIntInRange(
        patch.chat.maxToolRounds,
        'chat.maxToolRounds',
        SETTINGS_LIMITS.maxToolRounds
      );
      if (!check.ok) return check;
      next.chat.maxToolRounds = check.value;
    }

    if (patch.chat.aiTimeoutMs !== undefined) {
      const check = validateIntInRange(
        patch.chat.aiTimeoutMs,
        'chat.aiTimeoutMs',
        SETTINGS_LIMITS.aiTimeoutMs
      );
      if (!check.ok) return check;
      next.chat.aiTimeoutMs = check.value;
    }

    if (patch.chat.openaiModelOverride !== undefined) {
      if (typeof patch.chat.openaiModelOverride !== 'string') {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'chat.openaiModelOverride' },
          error: 'chat.openaiModelOverride harus berupa teks string.',
        };
      }
      const trimmed = patch.chat.openaiModelOverride.trim();
      if (trimmed.length > SETTINGS_LIMITS.openaiModelOverrideMaxLength) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'chat.openaiModelOverride' },
          error: `Nama model override maksimal ${SETTINGS_LIMITS.openaiModelOverrideMaxLength} karakter.`,
        };
      }
      next.chat.openaiModelOverride = trimmed;
    }
  }

  if (patch.memory !== undefined) {
    if (!patch.memory || typeof patch.memory !== 'object' || Array.isArray(patch.memory)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'memory' },
        error: 'Bagian memory harus berupa objek.',
      };
    }
    if (patch.memory.maxEntries !== undefined) {
      const check = validateIntInRange(
        patch.memory.maxEntries,
        'memory.maxEntries',
        SETTINGS_LIMITS.memoryMaxEntries
      );
      if (!check.ok) return check;
      next.memory.maxEntries = check.value;
    }
  }

  if (patch.media !== undefined) {
    if (!patch.media || typeof patch.media !== 'object' || Array.isArray(patch.media)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'media' },
        error: 'Bagian media harus berupa objek.',
      };
    }
    if (patch.media.imageCooldownSeconds !== undefined) {
      const check = validateIntInRange(
        patch.media.imageCooldownSeconds,
        'media.imageCooldownSeconds',
        SETTINGS_LIMITS.imageCooldownSeconds
      );
      if (!check.ok) return check;
      next.media.imageCooldownSeconds = check.value;
    }
  }

  if (patch.confirmations !== undefined) {
    if (
      !patch.confirmations ||
      typeof patch.confirmations !== 'object' ||
      Array.isArray(patch.confirmations)
    ) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'confirmations' },
        error: 'Bagian confirmations harus berupa objek.',
      };
    }
    if (patch.confirmations.ttlSeconds !== undefined) {
      const check = validateIntInRange(
        patch.confirmations.ttlSeconds,
        'confirmations.ttlSeconds',
        SETTINGS_LIMITS.confirmationTtlSeconds
      );
      if (!check.ok) return check;
      next.confirmations.ttlSeconds = check.value;
    }
  }

  if (patch.music !== undefined) {
    if (!patch.music || typeof patch.music !== 'object' || Array.isArray(patch.music)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'music' },
        error: 'Bagian music harus berupa objek.',
      };
    }
    if (patch.music.controlsEnabled !== undefined) {
      if (typeof patch.music.controlsEnabled !== 'boolean') {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'music.controlsEnabled', value: patch.music.controlsEnabled },
          error: 'music.controlsEnabled harus bernilai boolean (true/false).',
        };
      }
      next.music.controlsEnabled = patch.music.controlsEnabled;
    }
    if (patch.music.defaultVolume !== undefined) {
      const check = validateIntInRange(
        patch.music.defaultVolume,
        'music.defaultVolume',
        SETTINGS_LIMITS.musicDefaultVolume
      );
      if (!check.ok) return check;
      next.music.defaultVolume = check.value;
    }
    if (patch.music.maxQueueSize !== undefined) {
      const check = validateIntInRange(
        patch.music.maxQueueSize,
        'music.maxQueueSize',
        SETTINGS_LIMITS.musicMaxQueueSize
      );
      if (!check.ok) return check;
      next.music.maxQueueSize = check.value;
    }
    if (patch.music.maxPlaylistImport !== undefined) {
      const check = validateIntInRange(
        patch.music.maxPlaylistImport,
        'music.maxPlaylistImport',
        SETTINGS_LIMITS.musicMaxPlaylistImport
      );
      if (!check.ok) return check;
      next.music.maxPlaylistImport = check.value;
    }
  }

  return { ok: true, settings: next };
}

export function createSettingsStore({ filePath, envConfig = loadConfig() } = {}) {
  const targetPath = filePath || envConfig.settingsJsonFile;
  const store = createJsonStore({
    filePath: targetPath,
    defaultValue: () => createDefaultSettings(envConfig),
    normalize: (raw) => normalizeSettings(raw, envConfig),
    bootstrapOnMissing: true,
  });

  async function load() {
    const res = await store.read();
    return {
      ...res,
      settings: res.data,
      envDefaults: extractEnvSettingsDefaults(envConfig),
    };
  }

  async function saveSettings(patch, { expectedHash = null } = {}) {
    const res = await store.update(
      (current) => {
        const validated = validateSettingsUpdate(patch, current);
        if (!validated.ok) return validated;
        return { ok: true, data: validated.settings };
      },
      { expectedHash }
    );

    if (!res.ok) return res;
    return {
      ok: true,
      settings: res.data,
      data: res.data,
      sha256: res.sha256,
      sizeBytes: res.sizeBytes,
      updatedAt: res.updatedAt,
    };
  }

  async function resetSettings({ expectedHash = null } = {}) {
    const res = await store.write(createDefaultSettings(envConfig), { expectedHash });
    if (!res.ok) return res;
    return {
      ok: true,
      settings: res.data,
      data: res.data,
      sha256: res.sha256,
      sizeBytes: res.sizeBytes,
      updatedAt: res.updatedAt,
    };
  }

  return {
    filePath: store.filePath,
    load,
    saveSettings,
    resetSettings,
    getCachedSnapshot: store.getCachedSnapshot,
    getEnvDefaults: () => extractEnvSettingsDefaults(envConfig),
  };
}
