import OpenAI from 'openai';
import { config } from './config.js';
import { executeDiscordTool, getToolsForUser } from './tools/discordTools.js';
import { formatSystemTime } from './utils/discord.js';
import { createMemoryStore } from './utils/memory.js';
import { createPromptLoader } from './utils/prompt.js';

const client = new OpenAI({
  apiKey: config.openaiApiKey,
  baseURL: config.openaiBaseUrl,
  timeout: config.aiTimeoutMs,
  maxRetries: 1,
});

const promptLoader = createPromptLoader({
  filePath: config.systemPromptFile,
  fallbackPrompt: config.systemPrompt,
});

const memoryStore = createMemoryStore({
  mdPath: config.memoryMdFile,
  jsonPath: config.memoryJsonFile,
  maxEntries: config.maxMemoryEntries,
});

export function getMemoryStore() {
  return memoryStore;
}

export async function syncMemoryStore() {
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
const MAX_TOOL_ROUNDS = 8;
const MAX_HISTORY_TEXT_CHARS = 1200;
const channelHistories = new Map();

export async function getPromptStatus() {
  const result = await promptLoader.load();
  return {
    source: result.source,
    displayPath: promptLoader.displayPath(),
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

  const lines = [
    `[Waktu server saat ini: ${currentTimeText}]`,
    `[Pengirim: ${senderCallingLabel} | user_id: ${authorId} | authority_level: ${authorityLevel} | is_bot_admin: ${isBotAdmin}]`,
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
  const lines = [
    `[Waktu: ${currentTimeText} | Pengirim: ${senderLabel} | user_id: ${authorId} | authority_level: ${authorityLevel} | is_bot_admin: ${isBotAdmin}]`,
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

function getHistory(channelId) {
  if (config.maxHistoryMessages === 0) return [];
  return channelHistories.get(channelId) || [];
}

function appendHistory(channelId, userContent, assistantContent) {
  if (config.maxHistoryMessages === 0) return;

  let history = channelHistories.get(channelId) || [];
  history.push(
    { role: 'user', content: userContent },
    { role: 'assistant', content: assistantContent }
  );

  // Potong riwayat lama jika melebihi batas
  if (history.length > config.maxHistoryMessages) {
    history = history.slice(history.length - config.maxHistoryMessages);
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

export function recordConfirmationOutcome(channelId, choiceLabel, outcomeText) {
  appendHistory(channelId, `[Konfirmasi tombol: ${choiceLabel}]`, outcomeText);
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
  authorityLevel = isBotAdmin ? 'super_admin' : 'member',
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

  const loadedPrompt = await promptLoader.load();
  if (loadedPrompt.changed) {
    console.log(
      `[Prompt] Perubahan pada ${promptLoader.displayPath()} terdeteksi, prompt diperbarui otomatis.`
    );
  }

  const history = getHistory(channelId);
  const messages = [
    { role: 'system', content: loadedPrompt.text },
    ...history,
    { role: 'user', content: userContent },
  ];

  // Defense-in-depth: user biasa hanya mendapat tool publik (voice, musik, file, gambar), admin mendapat semua tool
  const activeTools = getToolsForUser(isBotAdmin);
  const pendingConfirmations = [];
  const outputAttachments = [];
  let showMusicControls = false;
  let hardcodedReply = null;

  let finalReply = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const requestPayload = {
      model: config.openaiModel,
      messages,
    };

    if (activeTools?.length > 0) {
      requestPayload.tools = activeTools;
      requestPayload.tool_choice = 'auto';
    }

    const completion = await client.chat.completions.create(requestPayload);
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
          botAdminUserIds: config.botAdminUserIds,
          memoryStore,
          confirmed: false,
          pendingConfirmations,
          inputImages,
          outputAttachments,
          imageConfig: {
            baseURL: config.openaiImageBaseUrl,
            apiKey: config.openaiImageApiKey,
            model: config.openaiImageModel,
            timeoutMs: Math.max(config.aiTimeoutMs, 90_000),
            cooldownMs: config.imageCooldownMs,
          },
          onMusicControls: () => {
            showMusicControls = true;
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
    const finalCompletion = await client.chat.completions.create({
      model: config.openaiModel,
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
    authorityLevel,
    currentTimeText,
    profilesByUserId: memoryContext.profilesByUserId,
    referencedMessage,
    inputImages,
    inputFiles,
    prompt,
  });

  appendHistory(channelId, historyUserSummary, finalReply);
  return {
    text: finalReply,
    pendingConfirmations,
    showMusicControls,
    outputAttachments,
    cooldownNotice: null,
  };
}
