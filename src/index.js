import {
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { getVoiceConnections } from '@discordjs/voice';
import { config } from './config.js';
import {
  generateReply,
  getMemoryStore,
  getPromptStatus,
  recordConfirmationOutcome,
  syncMemoryStore,
} from './ai.js';
import { executeDiscordTool, getCallerAuthority } from './tools/discordTools.js';
import {
  buildImageCooldownMessage,
  buildImageReadyMessage,
  clearAllImageCooldowns,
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
  getMusicQueueState,
  parseMusicControlCustomId,
  pauseMusicInGuild,
  resumeMusicInGuild,
  skipMusicInGuild,
  stopAllMusic,
  stopMusicPlayback,
} from './music/player.js';
import {
  extractMentionedChannels,
  extractMentionedRoles,
  extractMentionedUsers,
  extractPrompt,
  isChannelAllowed,
  splitMessage,
} from './utils/discord.js';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
  ],
});

const activeStopwatchTimers = new Set();

function startCooldownStopwatch(sentMessage, readyAt) {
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
        content: buildImageCooldownMessage({ remainingSeconds, readyAtUnix }),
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
        content: buildImageReadyMessage(),
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }, Math.max(0, readyAt - Date.now()));
  timeoutId.unref?.();
  activeStopwatchTimers.add(timeoutId);
}

function formatConfirmedOutcome(entry, result) {
  if (!result?.ok) {
    return `❌ **Aduh, gagal nih:** ${result?.error || 'aksinya belum bisa aku jalanin sekarang.'}`;
  }

  switch (entry.toolName) {
    case 'purge_messages': {
      const notes = [];
      if (result.skipped_older_than_14_days > 0) {
        notes.push(`${result.skipped_older_than_14_days} pesan >14 hari udah lewat batas Discord`);
      }
      if (result.skipped_protected_super_admin > 0) {
        notes.push(`${result.skipped_protected_super_admin} pesan Super Admin kesayanganku nggak boleh disentuh`);
      }
      const skippedNote = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      return `✅ **Beresss~** **${result.deleted_count}** pesan udah aku sapu bersih${skippedNote} ✨`;
    }
    case 'kick_member':
      return `✅ **Beresss~** **${result.target_name}** (<@${result.target_user_id}>) udah aku tendang keluar dari server 💅`;
    case 'ban_member':
      return `✅ **Beresss~** **${result.target_name}** (<@${result.target_user_id}>) udah aku ban permanen. Bye-bye! 💋`;
    case 'delete_role':
      return `✅ **Beresss~** Role **${result.deleted_role?.name}** udah aku hapus ya ✨`;
    case 'delete_channel':
      return `✅ **Beresss~** Channel **#${result.deleted_channel?.name}** udah aku hapus ✨`;
    case 'clear_memories': {
      const lockNote =
        result.skipped_super_admin_locked > 0
          ? ` (${result.skipped_super_admin_locked} catatan Super Admin tetap aku jaga aman)`
          : '';
      return `✅ **Beresss~** **${result.deleted_count}** catatan ingatanku di server ini udah aku hapus${lockNote} ✨`;
    }
    default:
      return `✅ **Beresss~** ${entry.summary} ✨`;
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Discord] Bot online sebagai ${readyClient.user.tag}`);
  console.log(`[AI] Model: ${config.openaiModel} | Base URL: ${config.openaiBaseUrl}`);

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
      `[Memory] Memori khusus siap (${memStatus.total} catatan tersinkron: memory.md -> data/memory.json).`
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

  if (config.allowedChannelIds.size > 0) {
    console.log(
      `[Filter] Aktif di ${config.allowedChannelIds.size} channel tertentu: ${[
        ...config.allowedChannelIds,
      ].join(', ')}`
    );
  }
});

client.on(Events.MessageCreate, async (message) => {
  // 1. Abaikan pesan dari bot lain atau pesan sistem
  if (message.author.bot || message.system) return;

  // 2. Pastikan hanya memproses pesan di server (guild)
  if (!message.inGuild()) return;

  // 3. Cek apakah bot benar-benar di-mention (abaikan @everyone, @here, dan mention role)
  const isMentioned = message.mentions.has(client.user, {
    ignoreEveryone: true,
    ignoreRoles: true,
  });

  if (!isChannelAllowed(message.channelId, config.allowedChannelIds)) {
    if (isMentioned) {
      console.log(
        `[Filter] Mention di #${message.channel?.name || message.channelId} (${message.channelId}) diabaikan karena tidak terdaftar di ALLOWED_CHANNEL_IDS.`
      );
    }
    return;
  }

  if (!isMentioned) {
    const botRole = message.guild.roles.botRoleFor?.(client.user);
    if (botRole && message.mentions.roles.has(botRole.id)) {
      console.log(
        `[Skip] Pesan di #${message.channel?.name || message.channelId} me-mention Role @${botRole.name}, bukan User/APP @${client.user.username}.`
      );
    }
    return;
  }

  // 4. Bersihkan teks prompt dari tag mention bot dan catat mention user/role/channel
  const prompt = extractPrompt(message, client.user.id);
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
      const referenced = await message.fetchReference();
      const refContent = referenced.content?.trim();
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
    await message.reply({
      content:
        'Hai manis~ Jangan cuma colek doang dong, tulis sekalian maumu atau kirim gambar/file ke aku 😘✨',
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
    });

    const {
      text: replyText,
      pendingConfirmations,
      showMusicControls,
      outputAttachments,
      cooldownNotice,
    } = await generateReply({
      channelId: message.channelId,
      authorId: message.author.id,
      authorName,
      invokerMember,
      isBotAdmin: authority.isAuthorizedAdmin,
      authorityLevel: authority.roleLabel,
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
    const attachedRows =
      confirmationRows.length > 0
        ? confirmationRows
        : showMusicControls
          ? [buildMusicControlRow(message.guildId)]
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

    if (lastSentMessage && cooldownNotice?.reason === 'cooldown' && cooldownNotice.readyAt) {
      startCooldownStopwatch(lastSentMessage, cooldownNotice.readyAt);
    }

    if (lastSentMessage && activeConfirmations.length > 0) {
      for (const item of activeConfirmations) {
        attachConfirmationExpiry(item.id, async (expiredEntry) => {
          const updatedRows = activeConfirmations.map((c) =>
            buildConfirmationRow(c.id, !inspectPendingConfirmation(c.id))
          );
          await lastSentMessage.edit({
            content: `⌛ **Kelamaan nih:** ${expiredEntry.summary} — 60 detik nggak diklik, jadi aku batalin aja ya 💅`,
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
        'Aduh maaf ya, kepala aku lagi agak pusing nih bentar... coba panggil aku lagi beberapa saat lagi ya 😘🥂',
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

    if (musicAction === 'queue') {
      if (!adminUser) {
        const botMember = interaction.guild.members.me || (await interaction.guild.members.fetchMe());
        const botVoice = await botMember.voice.fetch(true).catch(() => botMember.voice);
        if (botVoice?.channel) {
          const invokerMember = await interaction.guild.members
            .fetch(interaction.user.id)
            .catch(() => null);
          const invokerPerms = invokerMember
            ? botVoice.channel.permissionsFor?.(invokerMember)
            : null;
          if (invokerPerms && !invokerPerms.has(PermissionFlagsBits.ViewChannel)) {
            await interaction
              .reply({
                content: 'Ih kepo deh~ Aku lagi di voice channel privat yang nggak bisa kamu intip nih 💅',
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

      await interaction
        .update({ components: [buildMusicControlRow(interaction.guildId)] })
        .catch(() => {});
      await interaction
        .followUp({
          content:
            res.action === 'pause_music'
              ? `⏸️ Lagu **${res.title}** aku jeda bentar ya~`
              : `▶️ Oke, lagu **${res.title}** aku lanjutin lagi 🎶`,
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

      await interaction
        .update({ components: [buildMusicControlRow(interaction.guildId)] })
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
        ? `⏭️ **${res.skipped_title}** di-skip sama <@${interaction.user.id}>~\n🎵 **Lanjut muter:** **${res.next_track.title}** (${res.next_track.duration}) ✨`
        : `⏭️ **${res.skipped_title}** di-skip sama <@${interaction.user.id}>. Playlist-nya udah habis nih~ 🥂`;
      await interaction
        .followUp({
          content: skipMsg,
          components: res.next_track ? [buildMusicControlRow(interaction.guildId)] : [],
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
            content: 'Lagi nggak muter lagu apa-apa kok~',
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => {});
        return;
      }

      await interaction.update({ components: [] }).catch(() => {});
      await interaction
        .followUp({
          content: `⏹️ Oke, musiknya udah aku matiin dan antreannya diberesin atas permintaan <@${interaction.user.id}> 💋`,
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

  if (!confirmAuthority.isAuthorizedAdmin) {
    await interaction
      .reply({
        content:
          'Eits, enak aja pencet-pencet~ 😘 Aku cuma mau nurut sama Super Admin atau Administrator server aja ya, bukan kamu 💋',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  const consumed = consumePendingConfirmation(parsed.id, interaction.user.id);

  if (consumed.status === 'not_found') {
    await interaction
      .reply({
        content: 'Tombol ini udah lewat atau udah diproses barusan ya, manis~',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (consumed.status === 'unauthorized') {
    await interaction
      .reply({
        content: 'Heh, jangan usil deh~ Cuma yang nyuruh aku tadi yang boleh pencet Yes atau No 💅',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (consumed.status === 'expired') {
    await interaction
      .update({
        content: `⌛ **Kelamaan nih:** ${consumed.entry.summary} — udah lewat 60 detik, jadi aku batalin ya 💅`,
        components: [buildConfirmationRow(parsed.id, true)],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return;
  }

  const { entry } = consumed;

  if (parsed.decision === 'no') {
    const cancelledText = `❌ **Oke, gajadi ya:** ${entry.summary} 💋`;
    recordConfirmationOutcome(interaction.channelId, 'No', cancelledText);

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
      confirmed: true,
    });

    const outcomeText = formatConfirmedOutcome(entry, result);
    recordConfirmationOutcome(interaction.channelId, 'Yes', outcomeText);

    await interaction
      .editReply({
        content: outcomeText,
        components: [buildConfirmationRow(entry.id, true)],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  } catch (error) {
    console.error('[Confirmation Error]', error);
    const failText = `❌ **Aduh, gagal nih:** ${error?.message || 'ada kendala pas jalaninnya'}`;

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

// Matikan koneksi Discord dengan rapi saat proses dihentikan (Ctrl+C / PM2 stop)
function shutdown(signal) {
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
  client.destroy();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(config.discordToken).catch((error) => {
  console.error('[Login Error] Gagal login ke Discord:', error?.message || error);
  process.exit(1);
});
