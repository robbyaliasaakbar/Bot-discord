import OpenAI from 'openai';
import { config, loadConfig } from './config.js';
import { executeDiscordTool, getToolsForUser } from './tools/discordTools.js';
import { createPermissionsStore } from './tools/permissionRegistry.js';
import { formatSystemTime } from './utils/discord.js';
import { createMemoryStore } from './utils/memory.js';
import { createPromptLoader } from './utils/prompt.js';
import { createSettingsStore } from './utils/settings.js';

const openAIClientCache = new Map();

export function getActiveOpenAIClient(settings = null, runtimeConfig = null) {
  const cfg = runtimeConfig || (config.openaiApiKey && config.openaiBaseUrl ? config : loadConfig());
  const baseURL = String(cfg.openaiBaseUrl || '').trim();
  const apiKey = String(cfg.openaiApiKey || '').trim();
  const timeoutMs = Number(settings?.chat?.aiTimeoutMs) || cfg.aiTimeoutMs || 60_000;

  if (!apiKey || !baseURL) {
    throw new Error('Konfigurasi OPENAI_BASE_URL atau OPENAI_API_KEY belum tersedia.');
  }

  const cacheKey = `${baseURL}\0${apiKey}\0${timeoutMs}`;
  const cached = openAIClientCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  // Batasi ukuran cache agar hemat RAM jika pengaturan timeout sering diganti
  if (openAIClientCache.size >= 6) {
    const oldestKey = openAIClientCache.keys().next().value;
    openAIClientCache.delete(oldestKey);
  }

  const instance = new OpenAI({
    apiKey,
    baseURL,
    timeout: timeoutMs,
    maxRetries: 1,
  });
  openAIClientCache.set(cacheKey, instance);
  return instance;
}

const promptLoader = createPromptLoader({
  filePath: config.systemPromptFile,
  fallbackPrompt: config.systemPrompt,
});

const memoryStore = createMemoryStore({
  mdPath: config.memoryMdFile,
  jsonPath: config.memoryJsonFile,
  maxEntries: config.maxMemoryEntries,
});

const permissionsStore = createPermissionsStore({
  filePath: config.permissionsJsonFile,
  botAdminUserIds: config.botAdminUserIds,
});

const settingsStore = createSettingsStore({
  filePath: config.settingsJsonFile,
  envConfig: config,
});

export function getMemoryStore() {
  return memoryStore;
}

export function getPermissionsStore() {
  return permissionsStore;
}

export function getSettingsStore() {
  return settingsStore;
}

export function getPromptLoader() {
  return promptLoader;
}

export async function syncMemoryStore() {
  const loadedSettings = await settingsStore.load().catch(() => null);
  if (loadedSettings?.settings?.memory?.maxEntries) {
    memoryStore.setMaxEntries(loadedSettings.settings.memory.maxEntries);
  }
  const synced = await memoryStore.sync();
  const profiles = synced.memberProfiles?.length || 0;
  const entries = synced.entries?.length || 0;
  return {
    total: profiles + entries,
    profiles,
    entries,
    mdPath: config.memoryMdFile,
    jsonPath: config.memoryJsonFile,
  };
}

// Menyimpan riwayat obrolan singkat per channel di RAM (dibatasi agar hemat memori di VPS)
const MAX_TRACKED_CHANNELS = 100;
const DEFAULT_MAX_TOOL_ROUNDS = 8;
const MAX_HISTORY_TEXT_CHARS = 1200;
const MAX_HISTORY_EDIT_CHARS = 4000;
const MAX_HISTORY_PREVIEW_CHARS = 160;
const channelHistories = new Map();

function serializeHistoryContent(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts = [];
    let imageCount = 0;
    for (const part of content) {
      if (!part) continue;
      if (typeof part === 'string') {
        if (part) parts.push(part);
        continue;
      }
      if (part.type === 'text' && typeof part.text === 'string') {
        if (part.text) parts.push(part.text);
        continue;
      }
      if (part.type === 'image_url') {
        imageCount += 1;
        continue;
      }
      if (typeof part.text === 'string' && part.text) {
        parts.push(part.text);
      }
    }
    if (imageCount > 0) {
      parts.push(imageCount === 1 ? '[Gambar terlampir]' : `[${imageCount} gambar terlampir]`);
    }
    return parts.join('\n').trim();
  }
  if (content === null || content === undefined) {
    return '';
  }
  return String(content);
}

function buildHistoryPreview(text, maxChars = MAX_HISTORY_PREVIEW_CHARS) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 3)}...`;
}

function formatChannelHistorySnapshot(channelId, history) {
  const entries = Array.isArray(history) ? history : [];
  return {
    channelId: String(channelId),
    messageCount: entries.length,
    messages: entries.map((entry, index) => {
      const text = serializeHistoryContent(entry?.content);
      return {
        index,
        role: String(entry?.role || 'user'),
        contentPreview: buildHistoryPreview(text),
        content: text,
      };
    }),
  };
}

export function clearChannelHistory(channelId = null) {
  if (channelId) {
    const id = String(channelId).trim();
    const existed = channelHistories.delete(id);
    return {
      ok: true,
      clearedCount: existed ? 1 : 0,
      remainingChannels: channelHistories.size,
    };
  }

  const count = channelHistories.size;
  channelHistories.clear();
  return {
    ok: true,
    clearedCount: count,
    remainingChannels: 0,
  };
}

export function getHistoryStats() {
  return {
    trackedChannels: channelHistories.size,
    channelIds: [...channelHistories.keys()],
  };
}

export function getChannelHistoriesSnapshot(channelId = null) {
  if (channelId !== undefined && channelId !== null && String(channelId).trim() !== '') {
    const id = String(channelId).trim();
    const history = channelHistories.get(id);
    return history ? [formatChannelHistorySnapshot(id, history)] : [];
  }

  return [...channelHistories.entries()].map(([id, history]) =>
    formatChannelHistorySnapshot(id, history)
  );
}

export function updateChannelHistoryMessage(channelId, index, nextContent) {
  if (typeof channelId !== 'string' || !channelId.trim() || /\0/.test(channelId)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'channelId wajib berupa string yang valid.',
      details: { field: 'channelId' },
    };
  }

  const cleanChannelId = channelId.trim();
  const history = channelHistories.get(cleanChannelId);
  if (!history) {
    return {
      ok: false,
      code: 'HISTORY_CHANNEL_NOT_FOUND',
      message: `Riwayat RAM untuk channel "${cleanChannelId}" tidak ditemukan.`,
      details: { channelId: cleanChannelId },
    };
  }

  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'index harus berupa bilangan bulat non-negatif.',
      details: { field: 'index' },
    };
  }

  if (index >= history.length) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `index ${index} di luar batas riwayat channel (total ${history.length} pesan).`,
      details: { field: 'index', messageCount: history.length },
    };
  }

  if (typeof nextContent !== 'string' || /\0/.test(nextContent)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'content harus berupa string valid tanpa karakter null byte.',
      details: { field: 'content' },
    };
  }

  const trimmedContent = nextContent.trim();
  if (!trimmedContent) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'content tidak boleh kosong.',
      details: { field: 'content' },
    };
  }

  if (trimmedContent.length > MAX_HISTORY_EDIT_CHARS) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `content maksimal ${MAX_HISTORY_EDIT_CHARS} karakter.`,
      details: { field: 'content', maxLength: MAX_HISTORY_EDIT_CHARS },
    };
  }

  const prevEntry = history[index];
  history[index] = {
    role: prevEntry?.role || 'user',
    content: trimmedContent,
  };

  const snapshot = formatChannelHistorySnapshot(cleanChannelId, history);
  return {
    ok: true,
    channelId: cleanChannelId,
    messageCount: snapshot.messageCount,
    updatedMessage: snapshot.messages[index],
    messages: snapshot.messages,
  };
}

export async function getPromptStatus() {
  const cfg = config.systemPrompt ? config : loadConfig();
  promptLoader.setFallbackPrompt(cfg.systemPrompt);
  const result = await promptLoader.load();
  return {
    source: result.source,
    displayPath: promptLoader.displayPath(),
    sha256: result.sha256,
    sizeBytes: result.sizeBytes,
    updatedAt: result.updatedAt,
  };
}

function buildAttachmentContext({ inputImages, inputFiles, attachmentWarnings }) {
  const sections = [];

  if (inputImages?.length > 0) {
    inputImages.forEach((img, idx) => {
      sections.push(
        `[Lampiran gambar #${idx} (${img.sourceLabel}): ${img.name} | ${img.mimeType}]`
      );
    });
  }

  if (inputFiles?.length > 0) {
    for (const file of inputFiles) {
      const pageNote = file.pages ? ` | ${file.pages} halaman` : '';
      sections.push(
        [
          `[Lampiran file (${file.sourceLabel}): ${file.name} | tipe: ${file.kind}${pageNote}]`,
          '```',
          file.text,
          '```',
        ].join('\n')
      );
    }
  }

  if (attachmentWarnings?.length > 0) {
    sections.push(`[Catatan lampiran: ${attachmentWarnings.join(' | ')}]`);
  }

  return sections;
}

function formatUserPrompt({
  authorId,
  authorName,
  isBotAdmin,
  isBotSender = false,
  authorityLevel = isBotAdmin ? 'super_admin' : 'member',
  currentTimeText = formatSystemTime(),
  mentionedUsers,
  mentionedRoles,
  mentionedChannels,
  referencedMessage,
  memoryContextText,
  profilesByUserId = new Map(),
  inputImages,
  inputFiles,
  attachmentWarnings,
  prompt,
}) {
  const senderProfile = profilesByUserId.get(String(authorId || '')) || null;
  const senderCallingLabel = senderProfile?.calling_user
    ? `${senderProfile.calling_user} (discord_name: ${authorName})`
    : authorName;
  const senderTypeTag = isBotSender ? ' [Akun Bot Whitelist]' : '';

  const lines = [
    `[Waktu server saat ini: ${currentTimeText}]`,
    `[Pengirim: ${senderCallingLabel}${senderTypeTag} | user_id: ${authorId} | authority_level: ${authorityLevel} | is_bot_admin: ${isBotAdmin}]`,
  ];

  if (senderProfile) {
    lines.push(
      `[Profil Pengirim di Memori: user_id: ${senderProfile.user_id} | role: ${senderProfile.role} | calling_user: ${senderProfile.calling_user || '-'} | gender: ${senderProfile.gender || '-'} | character_user_id: ${senderProfile.character_user_id || '-'}]`
    );
  }

  if (mentionedUsers?.length > 0) {
    const mentionList = mentionedUsers
      .map((u) => {
        const profile = profilesByUserId.get(String(u.id || ''));
        if (!profile) return `@${u.name} (id:${u.id})`;
        return `@${u.name} (id:${u.id} | calling_user:${profile.calling_user || u.name} | role:${profile.role} | gender:${profile.gender || '-'} | character_user_id:${profile.character_user_id || '-'})`;
      })
      .join(', ');
    lines.push(`[Mention user: ${mentionList}]`);
  }

  if (mentionedRoles?.length > 0) {
    const roleList = mentionedRoles.map((r) => `@${r.name} (role_id:${r.id})`).join(', ');
    lines.push(`[Mention role: ${roleList}]`);
  }

  if (mentionedChannels?.length > 0) {
    const channelList = mentionedChannels
      .map((c) => `#${c.name} (channel_id:${c.id})`)
      .join(', ');
    lines.push(`[Mention channel: ${channelList}]`);
  }

  if (referencedMessage) {
    const refProfile = profilesByUserId.get(String(referencedMessage.authorId || '')) || null;
    if (refProfile) {
      lines.push(
        `[Membalas pesan dari ${refProfile.calling_user || referencedMessage.authorName} (discord_name: ${referencedMessage.authorName} | user_id: ${referencedMessage.authorId} | role: ${refProfile.role} | gender: ${refProfile.gender || '-'} | character_user_id: ${refProfile.character_user_id || '-'}): "${referencedMessage.content}"]`
      );
    } else {
      lines.push(
        `[Membalas pesan dari ${referencedMessage.authorName} (user_id: ${referencedMessage.authorId}): "${referencedMessage.content}"]`
      );
    }
  }

  if (memoryContextText) {
    lines.push(memoryContextText);
  }

  const attachmentSections = buildAttachmentContext({
    inputImages,
    inputFiles,
    attachmentWarnings,
  });
  if (attachmentSections.length > 0) {
    lines.push(...attachmentSections);
  }

  if (prompt) {
    lines.push(prompt);
  }

  return lines.join('\n');
}

function formatHistorySummary({
  authorId,
  authorName,
  isBotAdmin,
  isBotSender = false,
  authorityLevel = isBotAdmin ? 'super_admin' : 'member',
  currentTimeText = formatSystemTime(),
  profilesByUserId = new Map(),
  referencedMessage,
  inputImages,
  inputFiles,
  prompt,
}) {
  const senderProfile = profilesByUserId.get(String(authorId || '')) || null;
  const senderLabel = senderProfile?.calling_user || authorName;
  const senderTypeTag = isBotSender ? ' [Bot]' : '';
  const lines = [
    `[Waktu: ${currentTimeText} | Pengirim: ${senderLabel}${senderTypeTag} | user_id: ${authorId} | authority_level: ${authorityLevel} | is_bot_admin: ${isBotAdmin}]`,
  ];
  if (referencedMessage) {
    const refProfile = profilesByUserId.get(String(referencedMessage.authorId || '')) || null;
    const refLabel = refProfile?.calling_user || referencedMessage.authorName;
    lines.push(`[Membalas pesan dari ${refLabel} (user_id: ${referencedMessage.authorId})]`);
  }
  if (inputImages?.length > 0) {
    lines.push(`[Mengirim ${inputImages.length} gambar: ${inputImages.map((i) => i.name).join(', ')}]`);
  }
  if (inputFiles?.length > 0) {
    lines.push(`[Mengirim ${inputFiles.length} file: ${inputFiles.map((f) => f.name).join(', ')}]`);
  }
  if (prompt) {
    lines.push(prompt.slice(0, MAX_HISTORY_TEXT_CHARS));
  }
  return lines.join('\n');
}

function getHistory(channelId, maxHistoryMessages = config.maxHistoryMessages) {
  if (!maxHistoryMessages || maxHistoryMessages <= 0) return [];
  const history = channelHistories.get(channelId) || [];
  if (history.length <= maxHistoryMessages) return history;
  const sliced = history.slice(history.length - maxHistoryMessages);
  while (sliced.length > 0 && sliced[0].role !== 'user') {
    sliced.shift();
  }
  return sliced;
}

function appendHistory(
  channelId,
  userContent,
  assistantContent,
  maxHistoryMessages = config.maxHistoryMessages
) {
  if (!maxHistoryMessages || maxHistoryMessages <= 0) return;

  let history = channelHistories.get(channelId) || [];
  history.push(
    { role: 'user', content: userContent },
    { role: 'assistant', content: assistantContent }
  );

  // Potong riwayat lama jika melebihi batas
  if (history.length > maxHistoryMessages) {
    history = history.slice(history.length - maxHistoryMessages);
  }

  // Pastikan riwayat selalu diawali pesan 'user' (penting untuk beberapa provider/adapter AI)
  while (history.length > 0 && history[0].role !== 'user') {
    history.shift();
  }

  // Perbarui posisi key (LRU sederhana) agar channel aktif tidak terhapus
  channelHistories.delete(channelId);
  channelHistories.set(channelId, history);

  // Hapus channel paling lama tidak aktif jika melebihi batas cache
  if (channelHistories.size > MAX_TRACKED_CHANNELS) {
    const oldestKey = channelHistories.keys().next().value;
    channelHistories.delete(oldestKey);
  }
}

export function recordConfirmationOutcome(
  channelId,
  choiceLabel,
  outcomeText,
  maxHistoryMessages = null
) {
  const cachedLimit = settingsStore.getCachedSnapshot()?.data?.chat?.maxHistoryMessages;
  const effectiveLimit =
    maxHistoryMessages ?? cachedLimit ?? config.maxHistoryMessages;
  appendHistory(channelId, `[Konfirmasi tombol: ${choiceLabel}]`, outcomeText, effectiveLimit);
}

/**
 * Mengirim percakapan (teks, gambar multimodal, dan isi file) ke provider OpenAI-compatible
 * serta menjalankan tool calling Discord yang diizinkan.
 */
export async function generateReply({
  channelId,
  authorId,
  authorName,
  invokerMember,
  isBotAdmin,
  isBotSender = false,
  authorityLevel = isBotAdmin ? 'super_admin' : 'member',
  authority = null,
  mentionedUsers,
  mentionedRoles,
  mentionedChannels,
  referencedMessage,
  inputImages = [],
  inputFiles = [],
  attachmentWarnings = [],
  prompt,
  guild,
  channel,
  triggerMessageId,
  botUserId,
}) {
  const runtimeCfg = config.openaiApiKey && config.openaiBaseUrl ? config : loadConfig();

  const [loadedSettings, loadedPermissions] = await Promise.all([
    settingsStore.load(),
    permissionsStore.load(),
  ]);
  const settings = loadedSettings.settings;
  const permissions = loadedPermissions.policy;

  memoryStore.setMaxEntries(settings.memory.maxEntries);

  const relatedUserIds = [
    authorId,
    referencedMessage?.authorId,
    ...(mentionedUsers || []).map((u) => u.id),
  ].filter((id) => id && id !== 'unknown');

  const memoryContext = await memoryStore.getMemoryContext({
    guildId: guild?.id,
    relatedUserIds,
  });

  const currentTimeText = formatSystemTime();

  const userTextMessage = formatUserPrompt({
    authorId,
    authorName,
    isBotAdmin,
    isBotSender,
    authorityLevel,
    currentTimeText,
    mentionedUsers,
    mentionedRoles,
    mentionedChannels,
    referencedMessage,
    memoryContextText: memoryContext.text,
    profilesByUserId: memoryContext.profilesByUserId,
    inputImages,
    inputFiles,
    attachmentWarnings,
    prompt,
  });

  const userContent =
    inputImages.length > 0
      ? [
          { type: 'text', text: userTextMessage },
          ...inputImages.map((img) => ({
            type: 'image_url',
            image_url: { url: img.dataUrl },
          })),
        ]
      : userTextMessage;

  promptLoader.setFallbackPrompt(runtimeCfg.systemPrompt);
  const loadedPrompt = await promptLoader.load();
  if (loadedPrompt.changed) {
    console.log(
      `[Prompt] Perubahan pada ${promptLoader.displayPath()} terdeteksi, prompt diperbarui otomatis.`
    );
  }

  const maxHistoryMessages = settings.chat.maxHistoryMessages;
  const maxToolRounds = settings.chat.maxToolRounds || DEFAULT_MAX_TOOL_ROUNDS;
  const activeModel = settings.chat.openaiModelOverride?.trim() || runtimeCfg.openaiModel;
  const activeClient = getActiveOpenAIClient(settings, runtimeCfg);

  const history = getHistory(channelId, maxHistoryMessages);
  const messages = [
    { role: 'system', content: loadedPrompt.text },
    ...history,
    { role: 'user', content: userContent },
  ];

  const resolvedAuthority = authority || {
    roleLabel: authorityLevel,
    isSuperAdmin: authorityLevel === 'super_admin',
    isDiscordAdmin: authorityLevel === 'discord_admin',
    isAuthorizedAdmin: Boolean(isBotAdmin || authorityLevel === 'super_admin' || authorityLevel === 'discord_admin'),
  };

  // Defense-in-depth: daftar tool difilter dinamis berdasarkan authority, user, channel, dan permissions.json
  const activeTools = getToolsForUser({
    authority: resolvedAuthority,
    userId: authorId,
    channelId,
    permissions,
  });
  const pendingConfirmations = [];
  const outputAttachments = [];
  let showMusicControls = false;
  let hardcodedReply = null;

  let finalReply = '';
  const cooldownMs = Math.max(0, Number(settings.media.imageCooldownSeconds ?? 60) * 1000);
  const confirmationTtlMs = Math.max(1000, Number(settings.confirmations.ttlSeconds ?? 60) * 1000);

  for (let round = 0; round < maxToolRounds; round++) {
    const requestPayload = {
      model: activeModel,
      messages,
    };

    if (activeTools?.length > 0) {
      requestPayload.tools = activeTools;
      requestPayload.tool_choice = 'auto';
    }

    const completion = await activeClient.chat.completions.create(requestPayload);
    const assistantMessage = completion?.choices?.[0]?.message;

    if (!assistantMessage) {
      throw new Error('Provider AI tidak mengembalikan pilihan respons.');
    }

    const toolCalls = Array.isArray(assistantMessage.tool_calls)
      ? assistantMessage.tool_calls
      : [];

    if (toolCalls.length === 0) {
      finalReply = assistantMessage.content?.trim() || '';
      break;
    }

    messages.push({
      role: 'assistant',
      content: assistantMessage.content ?? null,
      tool_calls: toolCalls,
    });

    for (const toolCall of toolCalls) {
      const toolName = toolCall.function?.name;
      let parsedArgs = {};

      try {
        parsedArgs = toolCall.function?.arguments
          ? JSON.parse(toolCall.function.arguments)
          : {};
      } catch {
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify({
            ok: false,
            error: 'Argumen tool tidak berupa JSON yang valid.',
          }),
        });
        continue;
      }

      console.log(`[Tool] ${toolName} dipanggil oleh ${authorName} (${authorId})`);

      let toolResult;
      try {
        toolResult = await executeDiscordTool(toolName, parsedArgs, {
          guild,
          channel,
          invokerId: authorId,
          invokerMember,
          botUserId,
          triggerMessageId,
          botAdminUserIds: runtimeCfg.botAdminUserIds,
          memoryStore,
          permissions,
          settings,
          confirmationTtlMs,
          musicSettings: settings.music,
          confirmed: false,
          pendingConfirmations,
          inputImages,
          outputAttachments,
          imageConfig: {
            baseURL: runtimeCfg.openaiImageBaseUrl,
            apiKey: runtimeCfg.openaiImageApiKey,
            model: runtimeCfg.openaiImageModel,
            timeoutMs: Math.max(settings.chat.aiTimeoutMs, 90_000),
            cooldownMs,
          },
          onMusicControls: () => {
            if (settings.music.controlsEnabled !== false) {
              showMusicControls = true;
            }
          },
          onHardcodedReply: (text, meta) => {
            hardcodedReply = { text, meta };
          },
        });
      } catch (toolError) {
        toolResult = {
          ok: false,
          error: `Gagal menjalankan tool ${toolName}: ${toolError?.message || 'error tidak diketahui'}`,
        };
      }

      if (hardcodedReply) {
        return {
          text: hardcodedReply.text,
          pendingConfirmations: [],
          showMusicControls: false,
          outputAttachments: [],
          cooldownNotice: hardcodedReply.meta || null,
          controlsPolicy: permissions.controls,
          musicControlsEnabled: settings.music.controlsEnabled,
          confirmationTtlSeconds: settings.confirmations.ttlSeconds,
        };
      }

      messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify(toolResult),
      });
    }
  }

  // Jika setelah batas putaran tool AI belum memberi teks akhir, paksa jawaban ringkasan tanpa tools
  if (!finalReply) {
    const finalCompletion = await activeClient.chat.completions.create({
      model: activeModel,
      messages,
    });
    finalReply = finalCompletion?.choices?.[0]?.message?.content?.trim() || '';
  }

  if (!finalReply && outputAttachments.length > 0) {
    finalReply = 'Ini hasilnya sudah aku siapkan.';
  }

  if (!finalReply) {
    throw new Error('Tidak ada respons yang diterima.');
  }

  const historyUserSummary = formatHistorySummary({
    authorId,
    authorName,
    isBotAdmin,
    isBotSender,
    authorityLevel,
    currentTimeText,
    profilesByUserId: memoryContext.profilesByUserId,
    referencedMessage,
    inputImages,
    inputFiles,
    prompt,
  });

  appendHistory(channelId, historyUserSummary, finalReply, maxHistoryMessages);
  return {
    text: finalReply,
    pendingConfirmations,
    showMusicControls,
    outputAttachments,
    cooldownNotice: null,
    controlsPolicy: permissions.controls,
    musicControlsEnabled: settings.music.controlsEnabled,
    confirmationTtlSeconds: settings.confirmations.ttlSeconds,
  };
}
