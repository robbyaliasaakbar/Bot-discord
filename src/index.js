import './bootstrapEnv.js';
import {
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { getVoiceConnections } from '@discordjs/voice';
import { assertBotConfig, config } from './config.js';
import {
  clearChannelHistory,
  generateReply,
  getChannelHistoriesSnapshot,
  getHistoryStats,
  getMemoryStore,
  getPermissionsStore,
  getPromptStatus,
  getSettingsStore,
  recordConfirmationOutcome,
  syncMemoryStore,
  updateChannelHistoryMessage,
} from './ai.js';
import { executeDiscordTool, getCallerAuthority } from './tools/discordTools.js';
import {
  evaluateControlAccess,
  evaluateToolAccess,
} from './tools/permissionRegistry.js';
import {
  buildImageCooldownMessage,
  buildImageReadyMessage,
  clearAllImageCooldowns,
  clearImageCooldown,
  getImageCooldownSnapshot,
} from './tools/imageCooldown.js';
import { downloadAndProcessAttachments } from './utils/attachments.js';
import {
  attachConfirmationExpiry,
  buildConfirmationRow,
  clearAllPendingConfirmations,
  consumePendingConfirmation,
  inspectPendingConfirmation,
  parseConfirmationCustomId,
} from './tools/confirmations.js';
import {
  buildMusicControlRow,
  checkVoiceControlPermission,
  cycleMusicLoopInGuild,
  formatQueueText,
  getAllActiveMusicSessions,
  getMusicQueueState,
  parseMusicControlCustomId,
  pauseMusicInGuild,
  resumeMusicInGuild,
  setMusicLoopInGuild,
  setMusicRuntimeHooks,
  setMusicVolumeInGuild,
  skipMusicInGuild,
  stopAllMusic,
  stopMusicPlayback,
} from './music/player.js';
import {
  createBotLoopGuard,
  extractEmbedText,
  extractMentionedChannels,
  extractMentionedRoles,
  extractMentionedUsers,
  extractPrompt,
  isBotSenderAllowed,
  isChannelAllowed,
  isDirectReplyToBot,
  splitMessage,
} from './utils/discord.js';
import { createBotIpcServer } from './ipc/botIpcServer.js';

// Fail-closed jika variabel wajib di .env belum diisi
assertBotConfig();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
  ],
});

setMusicRuntimeHooks({
  getControlsPolicy: () => {
    const cachedSettings = getSettingsStore().getCachedSnapshot()?.data;
    const cachedPermissions = getPermissionsStore().getCachedSnapshot()?.data;
    return {
      controlsEnabled: cachedSettings?.music?.controlsEnabled !== false,
      controls: cachedPermissions?.controls || null,
    };
  },
});

const activeStopwatchTimers = new Set();
const botLoopGuard = createBotLoopGuard();

function resolveMusicControlTarget(musicAction, guildId) {
  switch (musicAction) {
    case 'toggle_pause': {
      const queueState = getMusicQueueState(guildId);
      return {
        controlName: 'music_button_toggle_pause',
        toolName: queueState.paused ? 'resume_music' : 'pause_music',
      };
    }
    case 'skip':
      return { controlName: 'music_button_skip', toolName: 'skip_music' };
    case 'stop':
      return { controlName: 'music_button_stop', toolName: 'stop_music' };
    case 'loop':
      return { controlName: 'music_button_loop', toolName: 'set_music_loop' };
    case 'queue':
      return { controlName: 'music_button_queue', toolName: 'get_music_queue' };
    default:
      return null;
  }
}

function startCooldownStopwatch(sentMessage, readyAt, totalCooldownSeconds = 60) {
  if (!sentMessage || !readyAt || readyAt <= Date.now()) return;

  const readyAtUnix = Math.ceil(readyAt / 1000);
  let intervalId = null;
  let timeoutId = null;

  const cleanup = () => {
    if (intervalId) {
      clearInterval(intervalId);
      activeStopwatchTimers.delete(intervalId);
      intervalId = null;
    }
    if (timeoutId) {
      clearTimeout(timeoutId);
      activeStopwatchTimers.delete(timeoutId);
      timeoutId = null;
    }
  };

  intervalId = setInterval(() => {
    const remainingMs = readyAt - Date.now();
    if (remainingMs <= 1500) return;

    const remainingSeconds = Math.ceil(remainingMs / 1000);
    sentMessage
      .edit({
        content: buildImageCooldownMessage({
          remainingSeconds,
          readyAtUnix,
          totalCooldownSeconds,
        }),
        allowedMentions: { parse: [] },
      })
      .catch(cleanup);
  }, 10_000);
  intervalId.unref?.();
  activeStopwatchTimers.add(intervalId);

  timeoutId = setTimeout(() => {
    cleanup();
    sentMessage
      .edit({
        content: buildImageReadyMessage(totalCooldownSeconds),
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }, Math.max(0, readyAt - Date.now()));
  timeoutId.unref?.();
  activeStopwatchTimers.add(timeoutId);
}

function formatConfirmedOutcome(entry, result) {
  if (!result?.ok) {
    return `Gagal menjalankan perintah. ${result?.error || 'Aksinya belum bisa aku jalankan sekarang.'}`;
  }

  switch (entry.toolName) {
    case 'purge_messages': {
      const notes = [];
      if (result.skipped_older_than_14_days > 0) {
        notes.push(`${result.skipped_older_than_14_days} pesan lebih dari 14 hari dilewati oleh aturan Discord`);
      }
      if (result.skipped_protected_super_admin > 0) {
        notes.push(`${result.skipped_protected_super_admin} pesan milik Super Admin tetap aku jaga`);
      }
      const skippedNote = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      return `Selesai. ${result.deleted_count} pesan sudah aku bersihkan${skippedNote}.`;
    }
    case 'kick_member':
      return `Selesai. ${result.target_name} (<@${result.target_user_id}>) sudah aku keluarkan dari server.`;
    case 'ban_member':
      return `Selesai. ${result.target_name} (<@${result.target_user_id}>) sudah aku blokir permanen dari server.`;
    case 'delete_role':
      return `Selesai. Role ${result.deleted_role?.name} sudah aku hapus.`;
    case 'delete_channel':
      return `Selesai. Channel #${result.deleted_channel?.name} sudah aku hapus.`;
    case 'clear_memories': {
      const lockNote =
        result.skipped_super_admin_locked > 0
          ? ` (${result.skipped_super_admin_locked} catatan Super Admin tetap aku lindungi)`
          : '';
      return `Selesai. ${result.deleted_count} catatan ingatanku di server ini sudah aku hapus${lockNote}.`;
    }
    default:
      return `Selesai. ${entry.summary}.`;
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Discord] Bot online sebagai ${readyClient.user.tag}`);

  const [loadedSettings, loadedPerms] = await Promise.all([
    getSettingsStore().load().catch(() => null),
    getPermissionsStore().load().catch(() => null),
  ]);
  const settings = loadedSettings?.settings;
  const activeModel = settings?.chat?.openaiModelOverride?.trim() || config.openaiModel;
  console.log(`[AI] Model: ${activeModel} | Base URL: ${config.openaiBaseUrl}`);

  if (loadedPerms?.policy) {
    console.log(
      `[Permissions] Katalog ${Object.keys(loadedPerms.policy.tools).length} tools & ${Object.keys(loadedPerms.policy.controls).length} kontrol aktif (auto-reload).`
    );
  }

  const promptStatus = await getPromptStatus().catch(() => null);
  if (promptStatus?.source === 'file') {
    console.log(`[Prompt] Dimuat dari ${promptStatus.displayPath} (auto-reload aktif).`);
  } else {
    console.log('[Prompt] Memakai fallback BOT_SYSTEM_PROMPT (file prompt belum diisi/tidak ditemukan).');
  }

  const memStatus = await syncMemoryStore().catch((err) => {
    console.error('[Memory Sync Error]', err?.message || err);
    return null;
  });
  if (memStatus) {
    console.log(
      `[Memory] Memori khusus siap (${memStatus.profiles} profil member, ${memStatus.entries} catatan umum tersinkron: memory.md -> data/memory.json).`
    );
  }

  if (config.botAdminUserIds.size === 0) {
    console.warn(
      '[Security] BOT_ADMIN_USER_IDS kosong. Aksi admin hanya mengikuti Administrator server Discord tanpa Super Admin pemilik bot.'
    );
  } else {
    console.log(
      `[Security] Kasta aktif: ${config.botAdminUserIds.size} Super Admin (kasta tertinggi) > Administrator server Discord.`
    );
  }

  const chatCfg = settings?.chat;
  if (chatCfg?.allowedChannelMode === 'whitelist') {
    console.log(
      `[Filter] Mode whitelist aktif di ${chatCfg.allowedChannelIds.length} channel: ${chatCfg.allowedChannelIds.join(', ')}`
    );
  } else if (chatCfg?.allowedChannelMode === 'blacklist') {
    console.log(
      `[Filter] Mode blacklist aktif mengabaikan ${chatCfg.ignoredChannelIds.length} channel.`
    );
  } else {
    console.log('[Filter] Mode channel: semua channel diizinkan.');
  }

  if (Array.isArray(chatCfg?.allowedBotUserIds) && chatCfg.allowedBotUserIds.length > 0) {
    console.log(
      `[Filter] Whitelist bot aktif untuk ${chatCfg.allowedBotUserIds.length} bot (rem anti-loop maks ${chatCfg.botMaxConsecutiveReplies ?? 3} balasan beruntun).`
    );
  } else {
    console.log('[Filter] Whitelist bot kosong: seluruh pesan dari bot lain diabaikan.');
  }
});

client.on(Events.MessageCreate, async (message) => {
  // 1. Abaikan pesan sistem, webhook, dan pesan dari diri sendiri
  if (message.system || message.webhookId) return;
  if (client.user && message.author?.id === client.user.id) return;

  // 2. Pastikan hanya memproses pesan di server (guild)
  if (!message.inGuild()) return;

  const isFromBot = Boolean(message.author?.bot);
  if (!isFromBot) {
    botLoopGuard.recordHumanMessage(message.channelId);
  }

  // 3. Cek apakah bot benar-benar di-mention (abaikan @everyone, @here, dan mention role)
  const isMentioned = message.mentions.has(client.user, {
    ignoreEveryone: true,
    ignoreRoles: true,
  });

  const loadedSettings = await getSettingsStore().load().catch(() => null);
  const chatSettings = loadedSettings?.settings?.chat || null;

  // 4. Jika pengirim adalah bot lain, hanya izinkan jika ada di whitelist allowedBotUserIds
  if (isFromBot) {
    const botAllowed = isBotSenderAllowed({
      authorId: message.author?.id,
      isBot: true,
      isWebhook: Boolean(message.webhookId),
      selfBotId: client.user?.id,
      allowedBotIds: chatSettings?.allowedBotUserIds ?? config.allowedBotUserIds,
    });
    if (!botAllowed) return;
  }

  const channelFilter = chatSettings || config.allowedChannelIds;

  if (!isChannelAllowed(message.channelId, channelFilter)) {
    if (isMentioned) {
      console.log(
        `[Filter] Mention di #${message.channel?.name || message.channelId} (${message.channelId}) diabaikan oleh filter channel (${loadedSettings?.settings?.chat?.allowedChannelMode || 'env'}).`
      );
    }
    return;
  }

  let fetchedReference = null;
  let isReplyToSelf = false;
  if (!isMentioned) {
    if (!isFromBot) {
      const botRole = message.guild.roles.botRoleFor?.(client.user);
      if (botRole && message.mentions.roles.has(botRole.id)) {
        console.log(
          `[Skip] Pesan di #${message.channel?.name || message.channelId} me-mention Role @${botRole.name}, bukan User/APP @${client.user.username}.`
        );
      }
      return;
    }

    isReplyToSelf = isDirectReplyToBot(message, client.user.id);
    if (!isReplyToSelf && message.reference?.messageId && !message.mentions?.repliedUser) {
      fetchedReference = await message.fetchReference().catch(() => null);
      isReplyToSelf = isDirectReplyToBot(message, client.user.id, fetchedReference);
    }
    if (!isReplyToSelf) {
      return;
    }
  }

  if (isFromBot) {
    const maxBotTurns = chatSettings?.botMaxConsecutiveReplies ?? 3;
    const loopCheck = botLoopGuard.canReplyToBot(
      message.channelId,
      message.author?.id,
      maxBotTurns
    );
    if (!loopCheck.allowed) {
      console.log(
        `[LoopGuard] Batas ${loopCheck.max} balasan beruntun ke bot ${message.author?.tag || message.author?.id} di #${message.channel?.name || message.channelId} tercapai; menunggu pesan member manusia.`
      );
      return;
    }
  }

  // 4. Bersihkan teks prompt dari tag mention bot dan catat mention user/role/channel
  const rawPrompt = extractPrompt(message, client.user.id);
  const prompt = rawPrompt || (isFromBot ? extractEmbedText(message) : '');
  const mentionedUsers = extractMentionedUsers(message, client.user.id);
  const mentionedRoles = extractMentionedRoles(message);
  const mentionedChannels = extractMentionedChannels(message);

  // Jika pesan me-reply pesan lain, ambil pengirim, isi pesan, & lampiran yang di-reply sebagai konteks
  let referencedMessage = null;
  const rawAttachments = [...(message.attachments?.values() || [])].map((att) => ({
    name: att.name,
    url: att.url,
    contentType: att.contentType,
    size: att.size,
    sourceLabel: 'lampiran pesan ini',
  }));

  if (message.reference?.messageId) {
    try {
      const referenced = fetchedReference || (await message.fetchReference());
      const refContent = referenced.content?.trim() || extractEmbedText(referenced);
      if (refContent || referenced.author) {
        referencedMessage = {
          authorId: referenced.author?.id || 'unknown',
          authorName:
            referenced.member?.displayName ||
            referenced.author?.globalName ||
            referenced.author?.username ||
            'User',
          content: refContent || '(pesan berisi media/embed tanpa teks)',
        };
      }
      for (const att of referenced.attachments?.values() || []) {
        rawAttachments.push({
          name: att.name,
          url: att.url,
          contentType: att.contentType,
          size: att.size,
          sourceLabel: 'lampiran di pesan yang di-reply',
        });
      }
    } catch {
      // Abaikan jika pesan yang di-reply sudah dihapus atau tidak bisa diakses
    }
  }

  // Jika user cuma tag @bot tanpa teks, tanpa reply, dan tanpa lampiran
  if (!prompt && !referencedMessage && rawAttachments.length === 0) {
    if (isFromBot) {
      return;
    }
    await message.reply({
      content:
        'Jangan hanya memanggil namaku saja. Tulis apa yang kamu inginkan, atau kirimkan gambar atau file untukku.',
      allowedMentions: { parse: [], repliedUser: true },
    });
    return;
  }

  // 5. Tampilkan indikator "sedang mengetik..." selama menunggu unduh lampiran, AI, & eksekusi tool
  let typingInterval;
  try {
    await message.channel.sendTyping();
    typingInterval = setInterval(() => {
      message.channel.sendTyping().catch(() => {});
    }, 8000);

    const {
      images: inputImages,
      files: inputFiles,
      warnings: attachmentWarnings,
    } = await downloadAndProcessAttachments(rawAttachments);

    const effectivePrompt =
      prompt ||
      (inputImages.length > 0 || inputFiles.length > 0
        ? 'Tolong lihat, baca, dan jelaskan isi gambar atau file yang dilampirkan ini.'
        : '');

    const invokerMember =
      message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));

    const authorName =
      invokerMember?.displayName ||
      message.author.globalName ||
      message.author.username;

    const authority = getCallerAuthority({
      invokerId: message.author.id,
      invokerMember,
      guild: message.guild,
      botAdminUserIds: config.botAdminUserIds,
      isBot: isFromBot,
    });

    const {
      text: replyText,
      pendingConfirmations,
      showMusicControls,
      outputAttachments,
      cooldownNotice,
      controlsPolicy,
      musicControlsEnabled,
      confirmationTtlSeconds,
    } = await generateReply({
      channelId: message.channelId,
      authorId: message.author.id,
      authorName,
      invokerMember,
      isBotAdmin: authority.isAuthorizedAdmin,
      isBotSender: isFromBot,
      authorityLevel: authority.roleLabel,
      authority,
      mentionedUsers,
      mentionedRoles,
      mentionedChannels,
      referencedMessage,
      inputImages,
      inputFiles,
      attachmentWarnings,
      prompt: effectivePrompt,
      guild: message.guild,
      channel: message.channel,
      triggerMessageId: message.id,
      botUserId: client.user.id,
    });

    // 6. Pecah balasan jika lebih dari batas karakter Discord lalu kirim bertahap
    const chunks = splitMessage(replyText);
    const activeConfirmations = pendingConfirmations.slice(0, 5);
    const confirmationRows = activeConfirmations.map((item) => buildConfirmationRow(item.id));
    const musicControlRow =
      showMusicControls && musicControlsEnabled !== false
        ? buildMusicControlRow(message.guildId, {
            controlsEnabled: musicControlsEnabled !== false,
            controls: controlsPolicy,
          })
        : null;
    const attachedRows =
      confirmationRows.length > 0
        ? confirmationRows
        : musicControlRow
          ? [musicControlRow]
          : [];
    const discordFiles = (outputAttachments || []).map(
      (att) => new AttachmentBuilder(att.buffer, { name: att.name })
    );
    let lastSentMessage = null;

    for (let i = 0; i < chunks.length; i++) {
      const isLastChunk = i === chunks.length - 1;
      const payload = {
        content: chunks[i],
        // Keamanan: cegah bot men-trigger @everyone / @here / role tanpa sengaja
        allowedMentions: { parse: [], repliedUser: i === 0 },
        ...(isLastChunk && attachedRows.length > 0 ? { components: attachedRows } : {}),
        ...(isLastChunk && discordFiles.length > 0 ? { files: discordFiles } : {}),
      };

      let sent;
      if (i === 0) {
        try {
          sent = await message.reply(payload);
        } catch {
          // Fallback jika pesan pemicu sempat terhapus sebelum balasan terkirim
          sent = await message.channel.send(payload);
        }
      } else {
        sent = await message.channel.send(payload);
      }

      if (isLastChunk) {
        lastSentMessage = sent;
      }
    }

    if (isFromBot && lastSentMessage) {
      botLoopGuard.recordBotReply(message.channelId, message.author.id);
    }

    if (lastSentMessage && cooldownNotice?.reason === 'cooldown' && cooldownNotice.readyAt) {
      const totalCooldownSeconds =
        cooldownNotice.totalCooldownSeconds ??
        loadedSettings?.settings?.media?.imageCooldownSeconds ??
        60;
      startCooldownStopwatch(lastSentMessage, cooldownNotice.readyAt, totalCooldownSeconds);
    }

    if (lastSentMessage && activeConfirmations.length > 0) {
      for (const item of activeConfirmations) {
        attachConfirmationExpiry(item.id, async (expiredEntry) => {
          const updatedRows = activeConfirmations.map((c) =>
            buildConfirmationRow(c.id, !inspectPendingConfirmation(c.id))
          );
          const ttlSec = expiredEntry.ttlSeconds || confirmationTtlSeconds || 60;
          await lastSentMessage.edit({
            content: `Waktu habis. Perintah ${expiredEntry.summary} aku batalkan karena tidak ada konfirmasi dalam ${ttlSec} detik.`,
            components: updatedRows,
            allowedMentions: { parse: [] },
          });
        });
      }
    }
  } catch (error) {
    console.error('[Error]', error?.status || '', error?.message || error);

    const errorPayload = {
      content:
        'Maaf, pikiranku lagi sedikit terganggu barusan. Coba panggil aku lagi beberapa saat lagi.',
      allowedMentions: { parse: [], repliedUser: true },
    };

    await message.reply(errorPayload).catch(() => message.channel.send(errorPayload).catch(() => {}));
  } finally {
    if (typingInterval) clearInterval(typingInterval);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isButton()) return;

  const musicAction = parseMusicControlCustomId(interaction.customId);
  if (musicAction) {
    if (!interaction.guild) return;
    const invokerMember =
      interaction.member ||
      (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));
    const musicAuthority = getCallerAuthority({
      invokerId: interaction.user.id,
      invokerMember,
      guild: interaction.guild,
      botAdminUserIds: config.botAdminUserIds,
    });
    const adminUser = musicAuthority.isAuthorizedAdmin;

    const [loadedSettings, loadedPerms] = await Promise.all([
      getSettingsStore().load(),
      getPermissionsStore().load(),
    ]);
    const settings = loadedSettings.settings;
    const permissions = loadedPerms.policy;

    if (settings.music.controlsEnabled === false) {
      await interaction
        .reply({
          content: 'Tombol kontrol musik sedang dinonaktifkan sementara oleh pengelola server.',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    const controlTarget = resolveMusicControlTarget(musicAction, interaction.guildId);
    if (!controlTarget) return;

    // Tutup celah bypass tombol musik: wajib lolos kontrol UI dan izin tool musik terkait
    const controlAccess = evaluateControlAccess({
      controlName: controlTarget.controlName,
      authority: musicAuthority,
      userId: interaction.user.id,
      permissions,
    });
    if (!controlAccess.allowed) {
      await interaction
        .reply({
          content: controlAccess.error,
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    const toolAccess = evaluateToolAccess({
      toolName: controlTarget.toolName,
      authority: musicAuthority,
      userId: interaction.user.id,
      channelId: interaction.channelId,
      permissions,
    });
    if (!toolAccess.allowed) {
      await interaction
        .reply({
          content: toolAccess.error,
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    const rowPolicy = {
      controlsEnabled: settings.music.controlsEnabled,
      controls: permissions.controls,
    };

    if (musicAction === 'queue') {
      if (!adminUser) {
        const botMember = interaction.guild.members.me || (await interaction.guild.members.fetchMe());
        const botVoice = await botMember.voice.fetch(true).catch(() => botMember.voice);
        if (botVoice?.channel) {
          const invokerPerms = invokerMember
            ? botVoice.channel.permissionsFor?.(invokerMember)
            : null;
          if (invokerPerms && !invokerPerms.has(PermissionFlagsBits.ViewChannel)) {
            await interaction
              .reply({
                content: 'Aku sedang berada di voice channel privat yang tidak bisa kamu akses.',
                flags: MessageFlags.Ephemeral,
              })
              .catch(() => {});
            return;
          }
        }
      }

      await interaction
        .reply({
          content: formatQueueText(getMusicQueueState(interaction.guildId)),
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    const permCheck = await checkVoiceControlPermission({
      guild: interaction.guild,
      invokerId: interaction.user.id,
      isAdmin: adminUser,
    });
    if (!permCheck.ok) {
      await interaction
        .reply({
          content: permCheck.error,
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    if (musicAction === 'toggle_pause') {
      const queueState = getMusicQueueState(interaction.guildId);
      const res = queueState.paused
        ? resumeMusicInGuild(interaction.guildId)
        : pauseMusicInGuild(interaction.guildId);

      if (!res.ok) {
        await interaction
          .reply({ content: res.error, flags: MessageFlags.Ephemeral })
          .catch(() => {});
        return;
      }

      const nextRow = buildMusicControlRow(interaction.guildId, rowPolicy);
      await interaction
        .update({ components: nextRow ? [nextRow] : [] })
        .catch(() => {});
      await interaction
        .followUp({
          content:
            res.action === 'pause_music'
              ? `Lagu ${res.title} aku jeda sementara.`
              : `Lagu ${res.title} aku lanjutkan lagi.`,
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }

    if (musicAction === 'loop') {
      const res = cycleMusicLoopInGuild(interaction.guildId);
      if (!res.ok) {
        await interaction
          .reply({ content: res.error, flags: MessageFlags.Ephemeral })
          .catch(() => {});
        return;
      }

      const nextRow = buildMusicControlRow(interaction.guildId, rowPolicy);
      await interaction
        .update({ components: nextRow ? [nextRow] : [] })
        .catch(() => {});
      return;
    }

    if (musicAction === 'skip') {
      const res = skipMusicInGuild(interaction.guildId);
      if (!res.ok) {
        await interaction
          .reply({ content: res.error, flags: MessageFlags.Ephemeral })
          .catch(() => {});
        return;
      }

      await interaction.update({ components: [] }).catch(() => {});
      const skipMsg = res.next_track
        ? `${res.skipped_title} dilewati atas permintaan <@${interaction.user.id}>.\nSedang diputar sekarang: ${res.next_track.title} (${res.next_track.duration}).`
        : `${res.skipped_title} dilewati atas permintaan <@${interaction.user.id}>. Antrean musik sudah habis.`;
      const nextRow = res.next_track ? buildMusicControlRow(interaction.guildId, rowPolicy) : null;
      await interaction
        .followUp({
          content: skipMsg,
          components: nextRow ? [nextRow] : [],
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
      return;
    }

    if (musicAction === 'stop') {
      const stopRes = stopMusicPlayback(interaction.guildId);
      if (!stopRes.had_active) {
        await interaction
          .reply({
            content: 'Tidak ada lagu yang sedang aku putar saat ini.',
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => {});
        return;
      }

      await interaction.update({ components: [] }).catch(() => {});
      await interaction
        .followUp({
          content: `Musik sudah aku hentikan dan antreannya aku bersihkan atas permintaan <@${interaction.user.id}>.`,
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
      return;
    }
  }

  const parsed = parseConfirmationCustomId(interaction.customId);
  if (!parsed) return;

  const confirmMember =
    interaction.member ||
    (interaction.guild
      ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
      : null);

  const confirmAuthority = getCallerAuthority({
    invokerId: interaction.user.id,
    invokerMember: confirmMember,
    guild: interaction.guild,
    botAdminUserIds: config.botAdminUserIds,
  });

  const [loadedSettings, loadedPerms] = await Promise.all([
    getSettingsStore().load(),
    getPermissionsStore().load(),
  ]);
  const settings = loadedSettings.settings;
  const permissions = loadedPerms.policy;

  const inspected = inspectPendingConfirmation(parsed.id);
  if (inspected) {
    const toolAccess = evaluateToolAccess({
      toolName: inspected.toolName,
      authority: confirmAuthority,
      userId: interaction.user.id,
      channelId: interaction.channelId || inspected.channelId,
      permissions,
    });
    if (!toolAccess.allowed) {
      await interaction
        .reply({
          content: toolAccess.error,
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
      return;
    }
  } else if (!confirmAuthority.isAuthorizedAdmin) {
    await interaction
      .reply({
        content:
          'Maaf ya, aku hanya menuruti perintah dari Super Admin dan Administrator server saja.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  const consumed = consumePendingConfirmation(parsed.id, interaction.user.id);

  if (consumed.status === 'not_found') {
    await interaction
      .reply({
        content: 'Konfirmasi ini sudah diproses atau tidak lagi tersedia.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (consumed.status === 'unauthorized') {
    await interaction
      .reply({
        content: 'Hanya pengirim perintah sebelumnya yang boleh menekan tombol Yes atau No ini.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (consumed.status === 'expired') {
    const ttlSec = consumed.entry.ttlSeconds || settings.confirmations.ttlSeconds || 60;
    await interaction
      .update({
        content: `Waktu habis. Perintah ${consumed.entry.summary} sudah lewat ${ttlSec} detik, jadi aku batalkan.`,
        components: [buildConfirmationRow(parsed.id, true)],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return;
  }

  const { entry } = consumed;

  if (parsed.decision === 'no') {
    const cancelledText = `Dibatalkan. Perintah ${entry.summary} tidak jadi aku jalankan.`;
    recordConfirmationOutcome(
      interaction.channelId,
      'No',
      cancelledText,
      settings.chat.maxHistoryMessages
    );

    await interaction
      .update({
        content: cancelledText,
        components: [buildConfirmationRow(entry.id, true)],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return;
  }

  try {
    await interaction.deferUpdate();

    console.log(`[Tool Confirmed] ${entry.toolName} oleh ${interaction.user.username} (${interaction.user.id})`);

    const result = await executeDiscordTool(entry.toolName, entry.args, {
      guild: interaction.guild,
      channel: interaction.channel,
      invokerId: interaction.user.id,
      invokerMember: confirmMember,
      botUserId: client.user.id,
      triggerMessageId: entry.triggerMessageId,
      confirmationMessageId: interaction.message?.id,
      botAdminUserIds: config.botAdminUserIds,
      memoryStore: getMemoryStore(),
      permissions,
      settings,
      confirmed: true,
    });

    const outcomeText = formatConfirmedOutcome(entry, result);
    recordConfirmationOutcome(
      interaction.channelId,
      'Yes',
      outcomeText,
      settings.chat.maxHistoryMessages
    );

    await interaction
      .editReply({
        content: outcomeText,
        components: [buildConfirmationRow(entry.id, true)],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  } catch (error) {
    console.error('[Confirmation Error]', error);
    const failText = `Gagal menjalankan perintah. ${error?.message || 'Ada kendala saat memprosesnya.'}`;

    await interaction
      .editReply({
        content: failText,
        components: [buildConfirmationRow(entry.id, true)],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }
});

client.on(Events.Error, (error) => {
  console.error('[Discord Client Error]', error);
});

let shuttingDown = false;
let ipcServer = null;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`[System] Menerima sinyal ${signal}, mematikan bot...`);
  for (const timer of activeStopwatchTimers) {
    clearTimeout(timer);
    clearInterval(timer);
  }
  activeStopwatchTimers.clear();
  clearAllImageCooldowns();
  stopAllMusic();
  for (const conn of getVoiceConnections().values()) {
    conn.destroy();
  }
  clearAllPendingConfirmations();

  if (ipcServer) {
    await ipcServer.stop().catch(() => {});
    ipcServer = null;
  }

  client.destroy();
  process.exit(0);
}

ipcServer = createBotIpcServer({
  socketPath: config.botIpcPath,
  client,
  musicActions: {
    getAllActiveMusicSessions,
    pauseMusicInGuild,
    resumeMusicInGuild,
    skipMusicInGuild,
    stopMusicPlayback,
    setMusicVolumeInGuild,
    setMusicLoopInGuild,
  },
  clearHistory: clearChannelHistory,
  clearCooldown: clearImageCooldown,
  getHistoryStats,
  getHistoriesSnapshot: getChannelHistoriesSnapshot,
  updateHistoryMessage: updateChannelHistoryMessage,
  getCooldownSnapshot: getImageCooldownSnapshot,
  onShutdown: (sig) => shutdown(sig),
});

ipcServer
  .start()
  .then(({ socketPath }) => {
    console.log(`[IPC] Server aktif di ${socketPath}`);
  })
  .catch((err) => {
    console.warn('[IPC Warning] Gagal membuka UDS IPC server:', err?.message || err);
  });

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(config.discordToken).catch(async (error) => {
  console.error('[Login Error] Gagal login ke Discord:', error?.message || error);
  if (ipcServer) {
    await ipcServer.stop().catch(() => {});
  }
  process.exit(1);
});
