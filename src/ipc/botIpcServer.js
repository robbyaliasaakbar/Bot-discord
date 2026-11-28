import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import {
  getAllActiveMusicSessions,
  pauseMusicInGuild,
  resumeMusicInGuild,
  setMusicLoopInGuild,
  setMusicVolumeInGuild,
  skipMusicInGuild,
  stopMusicPlayback,
} from '../music/player.js';
import { clearImageCooldown, getImageCooldownSnapshot } from '../tools/imageCooldown.js';

const MAX_IPC_LINE_BYTES = 128 * 1024;
const SNOWFLAKE_REGEX = /^\d{17,20}$/;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_DISCORD_MESSAGE_CHARS = 2000;

function formatChannelType(type) {
  if (typeof type === 'string') return type;
  switch (type) {
    case ChannelType.GuildText:
      return 'text';
    case ChannelType.GuildVoice:
      return 'voice';
    case ChannelType.GuildCategory:
      return 'category';
    case ChannelType.GuildAnnouncement:
      return 'announcement';
    case ChannelType.GuildStageVoice:
      return 'stage';
    case ChannelType.GuildForum:
      return 'forum';
    case ChannelType.GuildMedia:
      return 'media';
    default:
      return String(type ?? 'unknown');
  }
}

async function resolveGuild(client, guildId) {
  const id = String(guildId || '').trim();
  if (!id) return null;
  const cached = client?.guilds?.cache?.get?.(id);
  if (cached) return cached;
  if (typeof client?.guilds?.fetch === 'function') {
    return client.guilds.fetch(id).catch(() => null);
  }
  return null;
}

async function resolveChannel(client, channelId) {
  const id = String(channelId || '').trim();
  if (!id) return null;

  const cached = client?.channels?.cache?.get?.(id);
  if (cached) return cached;

  if (typeof client?.channels?.fetch === 'function') {
    const fetched = await client.channels.fetch(id).catch(() => null);
    if (fetched) return fetched;
  }

  const guilds = client?.guilds?.cache ? [...client.guilds.cache.values()] : [];
  for (const guild of guilds) {
    const guildCached = guild?.channels?.cache?.get?.(id);
    if (guildCached) return guildCached;
    if (typeof guild?.channels?.fetch === 'function') {
      const guildFetched = await guild.channels.fetch(id).catch(() => null);
      if (guildFetched) return guildFetched;
    }
  }

  return null;
}

function validateGuildTextChannel(channel, channelId) {
  if (!channel) {
    return {
      ok: false,
      status: 404,
      error: {
        code: 'CHANNEL_NOT_FOUND',
        message: `Channel Discord dengan ID "${channelId}" tidak ditemukan.`,
      },
    };
  }

  if (!channel.guild || channel.isDMBased?.()) {
    return {
      ok: false,
      status: 400,
      error: {
        code: 'UNSUPPORTED_CHANNEL_TYPE',
        message: 'Hanya channel teks di dalam server Discord (bukan DM) yang didukung.',
      },
    };
  }

  const isTextBased =
    typeof channel.isTextBased === 'function'
      ? Boolean(channel.isTextBased())
      : Boolean(channel.messages && typeof channel.messages.fetch === 'function');

  if (!isTextBased || !channel.messages) {
    return {
      ok: false,
      status: 400,
      error: {
        code: 'UNSUPPORTED_CHANNEL_TYPE',
        message: `Channel #${channel.name || channelId} bukan channel teks yang mendukung pesan.`,
      },
    };
  }

  return { ok: true };
}

function checkChannelPermissions(channel, requirements, actionLabel) {
  if (typeof channel?.permissionsFor !== 'function' || !channel.guild?.members?.me) {
    return { ok: true };
  }
  const perms = channel.permissionsFor(channel.guild.members.me);
  if (!perms || typeof perms.has !== 'function') {
    return { ok: true };
  }

  const missing = requirements.filter((r) => !perms.has(r.flag)).map((r) => r.label);
  if (missing.length > 0) {
    return {
      ok: false,
      status: 403,
      error: {
        code: 'DISCORD_PERMISSION_DENIED',
        message: `Bot tidak memiliki izin ${missing.join(' & ')} di channel ini untuk ${actionLabel}.`,
        details: { missingPermissions: missing },
      },
    };
  }

  return { ok: true };
}

function mapDiscordApiError(err, fallbackMessage) {
  const code = err?.code;
  if (code === 10003) {
    return {
      ok: false,
      status: 404,
      error: { code: 'CHANNEL_NOT_FOUND', message: 'Channel Discord tidak ditemukan.' },
    };
  }
  if (code === 10008 || /unknown message/i.test(err?.message || '')) {
    return {
      ok: false,
      status: 404,
      error: { code: 'MESSAGE_NOT_FOUND', message: 'Pesan Discord tidak ditemukan atau sudah dihapus.' },
    };
  }
  if (code === 50001 || code === 50013) {
    return {
      ok: false,
      status: 403,
      error: {
        code: 'DISCORD_PERMISSION_DENIED',
        message: 'Bot tidak memiliki izin Discord untuk melakukan aksi ini.',
      },
    };
  }
  if (code === 50005) {
    return {
      ok: false,
      status: 403,
      error: {
        code: 'ONLY_SELF_MESSAGE_EDITABLE',
        message: 'Hanya pesan yang dikirim oleh Aisyah sendiri yang dapat diedit.',
      },
    };
  }
  if (code === 50035) {
    return {
      ok: false,
      status: 400,
      error: {
        code: 'VALIDATION_ERROR',
        message: err?.message || 'Payload pesan ditolak oleh validasi Discord.',
      },
    };
  }
  return {
    ok: false,
    status: 502,
    error: {
      code: 'DISCORD_API_ERROR',
      message: err?.message || fallbackMessage,
    },
  };
}

async function resolveMessage(channel, messageId) {
  if (typeof channel?.messages?.fetch === 'function') {
    try {
      const fetched = await channel.messages.fetch(messageId);
      if (fetched) {
        if (typeof fetched.get === 'function') {
          const fromCol = fetched.get(messageId);
          if (fromCol) return { ok: true, message: fromCol };
        } else if (
          fetched.id !== undefined ||
          typeof fetched.edit === 'function' ||
          typeof fetched.delete === 'function'
        ) {
          return { ok: true, message: fetched };
        }
      }
    } catch (err) {
      if (err?.code === 10008 || /unknown message|not found/i.test(err?.message || '')) {
        return {
          ok: false,
          status: 404,
          error: {
            code: 'MESSAGE_NOT_FOUND',
            message: `Pesan dengan ID "${messageId}" tidak ditemukan di channel ini.`,
          },
        };
      }
      return mapDiscordApiError(err, 'Gagal mengambil pesan dari Discord.');
    }
  }

  const cached = channel?.messages?.cache?.get?.(messageId);
  if (cached) {
    return { ok: true, message: cached };
  }

  return {
    ok: false,
    status: 404,
    error: {
      code: 'MESSAGE_NOT_FOUND',
      message: `Pesan dengan ID "${messageId}" tidak ditemukan di channel ini.`,
    },
  };
}

function toIsoTimestamp(dateObj, fallbackMs = null) {
  if (dateObj instanceof Date && !Number.isNaN(dateObj.getTime())) {
    return dateObj.toISOString();
  }
  if (typeof dateObj === 'string' && dateObj.trim()) {
    return dateObj;
  }
  if (fallbackMs !== null && fallbackMs !== undefined && Number.isFinite(Number(fallbackMs))) {
    return new Date(Number(fallbackMs)).toISOString();
  }
  return null;
}

function buildReplyPreview(refMsg) {
  if (!refMsg) return null;
  const rawText = String(refMsg.cleanContent ?? refMsg.content ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (rawText) {
    return rawText.length > 120 ? `${rawText.slice(0, 117)}...` : rawText;
  }
  const hasAttachments =
    (refMsg.attachments?.size ?? (Array.isArray(refMsg.attachments) ? refMsg.attachments.length : 0)) > 0;
  const hasEmbeds =
    (Array.isArray(refMsg.embeds) ? refMsg.embeds.length : (refMsg.embeds?.size ?? 0)) > 0;
  if (hasAttachments || hasEmbeds) {
    return '(pesan berisi media/embed)';
  }
  return '';
}

function serializeDiscordMessage(msg, { channel, client, fetchedById = null } = {}) {
  const botUserId = client?.user?.id ? String(client.user.id) : '';
  const authorId = msg.author?.id ? String(msg.author.id) : '';
  const isSelf = Boolean(botUserId && authorId && authorId === botUserId);

  const refMessageId = msg.reference?.messageId ? String(msg.reference.messageId) : null;
  let refAuthorName = null;
  let refPreview = null;
  if (refMessageId) {
    const refMsg =
      fetchedById?.get?.(refMessageId) ||
      channel?.messages?.cache?.get?.(refMessageId) ||
      null;
    if (refMsg) {
      refAuthorName =
        refMsg.member?.displayName ||
        refMsg.author?.globalName ||
        refMsg.author?.username ||
        'unknown';
      refPreview = buildReplyPreview(refMsg);
    }
  }

  const rawAttachments =
    typeof msg.attachments?.values === 'function'
      ? [...msg.attachments.values()]
      : Array.isArray(msg.attachments)
        ? msg.attachments
        : [];

  return {
    id: String(msg.id || ''),
    channelId: String(msg.channelId || channel?.id || ''),
    guildId: msg.guildId ? String(msg.guildId) : String(channel?.guild?.id || ''),
    author: {
      id: authorId,
      username: msg.author?.username || 'unknown',
      displayName:
        msg.member?.displayName ||
        msg.author?.globalName ||
        msg.author?.username ||
        'unknown',
      isBot: Boolean(msg.author?.bot),
      isSelf,
    },
    content: String(msg.content || ''),
    cleanContent: String(msg.cleanContent ?? msg.content ?? ''),
    createdAt: toIsoTimestamp(msg.createdAt, msg.createdTimestamp ?? Date.now()),
    editedAt: toIsoTimestamp(msg.editedAt, msg.editedTimestamp ?? null),
    replyTo: refMessageId
      ? {
          id: refMessageId,
          authorName: refAuthorName,
          preview: refPreview,
        }
      : null,
    attachments: rawAttachments.map((a) => ({
      id: String(a.id || ''),
      name: a.name || 'lampiran',
      contentType: a.contentType || null,
      size: a.size ?? null,
      url: a.url || null,
    })),
    embedsCount: Array.isArray(msg.embeds) ? msg.embeds.length : (msg.embeds?.size ?? 0),
    editable: isSelf,
    deletable: isSelf,
  };
}

function compareMessagesChronological(a, b) {
  const ta = a.createdTimestamp ?? (a.createdAt ? Date.parse(a.createdAt) : 0);
  const tb = b.createdTimestamp ?? (b.createdAt ? Date.parse(b.createdAt) : 0);
  if (ta !== tb) return ta - tb;
  const idA = String(a.id || '');
  const idB = String(b.id || '');
  if (SNOWFLAKE_REGEX.test(idA) && SNOWFLAKE_REGEX.test(idB)) {
    const bigA = BigInt(idA);
    const bigB = BigInt(idB);
    return bigA < bigB ? -1 : bigA > bigB ? 1 : 0;
  }
  return idA.localeCompare(idB);
}

function validateDiscordContent(rawContent) {
  if (typeof rawContent !== 'string' || /\0/.test(rawContent)) {
    return {
      ok: false,
      status: 400,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'content wajib berupa string valid tanpa karakter null byte.',
        details: { field: 'content' },
      },
    };
  }
  const trimmed = rawContent.trim();
  if (!trimmed) {
    return {
      ok: false,
      status: 400,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'content pesan tidak boleh kosong.',
        details: { field: 'content' },
      },
    };
  }
  if (trimmed.length > MAX_DISCORD_MESSAGE_CHARS) {
    return {
      ok: false,
      status: 400,
      error: {
        code: 'VALIDATION_ERROR',
        message: `content pesan maksimal ${MAX_DISCORD_MESSAGE_CHARS} karakter.`,
        details: { field: 'content', maxLength: MAX_DISCORD_MESSAGE_CHARS },
      },
    };
  }
  return { ok: true, content: trimmed };
}

function serializeMember(member) {
  return {
    userId: String(member.id),
    username: member.user?.username || String(member.id),
    globalName: member.user?.globalName || null,
    displayName:
      member.displayName || member.user?.globalName || member.user?.username || String(member.id),
    bot: Boolean(member.user?.bot),
    avatarUrl: typeof member.displayAvatarURL === 'function' ? member.displayAvatarURL() : null,
    highestRole: member.roles?.highest?.name || null,
  };
}

function checkExistingSocket(socketPath) {
  return new Promise((resolve) => {
    const probe = net.createConnection({ path: socketPath });
    let settled = false;

    const finish = (alive) => {
      if (settled) return;
      settled = true;
      probe.destroy();
      resolve(alive);
    };

    probe.setTimeout(400);
    probe.once('connect', () => finish(true));
    probe.once('timeout', () => finish(false));
    probe.once('error', () => finish(false));
  });
}

export function createBotIpcServer({
  socketPath,
  client,
  musicActions = {
    getAllActiveMusicSessions,
    pauseMusicInGuild,
    resumeMusicInGuild,
    skipMusicInGuild,
    stopMusicPlayback,
    setMusicVolumeInGuild,
    setMusicLoopInGuild,
  },
  clearHistory = () => ({ ok: true, clearedCount: 0, remainingChannels: 0 }),
  clearCooldown = clearImageCooldown,
  getHistoryStats = () => ({ trackedChannels: 0 }),
  getHistoriesSnapshot = () => [],
  updateHistoryMessage = () => ({
    ok: false,
    code: 'NOT_SUPPORTED',
    message: 'Operasi update runtime history belum dikonfigurasi.',
  }),
  getCooldownSnapshot = getImageCooldownSnapshot,
  onShutdown = null,
} = {}) {
  if (!socketPath) {
    throw new Error('createBotIpcServer membutuhkan socketPath.');
  }

  const resolvedSocketPath = path.resolve(String(socketPath));
  const activeSockets = new Set();
  let server = null;
  let started = false;
  let closing = false;

  async function handleAction(action, params = {}) {
    switch (action) {
      case 'overview': {
        const sessions = musicActions.getAllActiveMusicSessions();
        const historyStats = getHistoryStats?.() || { trackedChannels: 0 };
        const cooldownSnap = getCooldownSnapshot?.() || { count: 0 };
        const discordReady = Boolean(client?.isReady?.());
        const rawPing = client?.ws?.ping;

        return {
          ok: true,
          data: {
            online: true,
            discordReady,
            tag: client?.user?.tag || null,
            userId: client?.user?.id || null,
            pingMs: discordReady && Number.isFinite(rawPing) ? Math.round(rawPing) : null,
            uptimeSeconds: Math.floor(process.uptime()),
            guildCount: client?.guilds?.cache?.size ?? 0,
            memoryRssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
            pid: process.pid,
            musicActiveGuilds: sessions.length,
            trackedHistoryChannels: historyStats.trackedChannels ?? 0,
            activeImageCooldowns: cooldownSnap.count ?? cooldownSnap.activeCooldowns?.length ?? 0,
          },
        };
      }

      case 'guilds': {
        const cache = client?.guilds?.cache;
        const guilds = cache ? [...cache.values()] : [];
        return {
          ok: true,
          data: {
            guilds: guilds.map((g) => ({
              id: String(g.id),
              name: g.name || String(g.id),
              memberCount: g.memberCount ?? null,
              ownerId: g.ownerId ? String(g.ownerId) : null,
              iconUrl: typeof g.iconURL === 'function' ? g.iconURL() : null,
            })),
          },
        };
      }

      case 'guildResources': {
        const guild = await resolveGuild(client, params?.guildId);
        if (!guild) {
          return {
            ok: false,
            error: {
              code: 'GUILD_NOT_FOUND',
              message: `Server Discord dengan ID "${params?.guildId || ''}" tidak ditemukan.`,
            },
          };
        }

        const channelsRaw = guild.channels?.fetch
          ? await guild.channels.fetch()
          : guild.channels?.cache;
        const rolesRaw = guild.roles?.fetch ? await guild.roles.fetch() : guild.roles?.cache;

        const channelEntries = channelsRaw ? [...channelsRaw.values()].filter(Boolean) : [];
        const channelNameMap = new Map(channelEntries.map((c) => [String(c.id), c.name]));

        const channels = channelEntries
          .sort((a, b) => (a.rawPosition ?? a.position ?? 0) - (b.rawPosition ?? b.position ?? 0))
          .map((ch) => ({
            id: String(ch.id),
            name: ch.name,
            type: formatChannelType(ch.type),
            parentId: ch.parentId ? String(ch.parentId) : null,
            parentName:
              ch.parent?.name ||
              (ch.parentId ? channelNameMap.get(String(ch.parentId)) || null : null),
            position: ch.rawPosition ?? ch.position ?? 0,
          }));

        const roleEntries = rolesRaw ? [...rolesRaw.values()].filter(Boolean) : [];
        const roles = roleEntries
          .filter((r) => String(r.id) !== String(guild.id))
          .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
          .map((r) => ({
            id: String(r.id),
            name: r.name,
            position: r.position ?? 0,
            color: r.hexColor || r.color || '#000000',
            managed: Boolean(r.managed),
          }));

        return {
          ok: true,
          data: {
            guildId: String(guild.id),
            guildName: guild.name || String(guild.id),
            channels,
            roles,
          },
        };
      }

      case 'guildMembers': {
        const guild = await resolveGuild(client, params?.guildId);
        if (!guild) {
          return {
            ok: false,
            error: {
              code: 'GUILD_NOT_FOUND',
              message: `Server Discord dengan ID "${params?.guildId || ''}" tidak ditemukan.`,
            },
          };
        }

        const limit = Math.min(Math.max(Number.parseInt(params?.limit, 10) || 25, 1), 100);
        const query = String(params?.q || '').trim();
        const onlyBots = Boolean(params?.onlyBots);
        const selfBotId = client.user?.id ? String(client.user.id) : null;
        const matchesMemberFilter = (m) => {
          if (!m) return false;
          if (!onlyBots) return true;
          return Boolean(m.user?.bot) && (!selfBotId || String(m.id) !== selfBotId);
        };
        const rawIds = Array.isArray(params?.ids)
          ? params.ids
          : typeof params?.ids === 'string'
            ? params.ids.split(',')
            : [];
        const requestedIds = [
          ...new Set(rawIds.map((id) => String(id || '').trim()).filter((id) => SNOWFLAKE_REGEX.test(id))),
        ];

        const matchedMap = new Map();

        const fetchSingleMember = async (memberId) => {
          const cached = guild.members?.cache?.get?.(memberId);
          if (cached) return cached;
          if (typeof guild.members?.fetch === 'function') {
            return guild.members.fetch(memberId).catch(() => null);
          }
          return null;
        };

        for (const id of requestedIds) {
          if (matchedMap.size >= limit) break;
          const m = await fetchSingleMember(id);
          if (matchesMemberFilter(m)) matchedMap.set(String(m.id), m);
        }

        if (query) {
          if (SNOWFLAKE_REGEX.test(query)) {
            const exact = await fetchSingleMember(query);
            if (matchesMemberFilter(exact)) {
              matchedMap.set(String(exact.id), exact);
            }
          }

          if (matchedMap.size < limit && typeof guild.members?.search === 'function') {
            try {
              const found = await guild.members.search({
                query,
                limit: onlyBots ? Math.max(limit, 50) : limit,
              });
              for (const m of found?.values?.() || []) {
                if (matchedMap.size >= limit) break;
                if (matchesMemberFilter(m)) {
                  matchedMap.set(String(m.id), m);
                }
              }
            } catch {
              // Abaikan kegagalan search API dan lanjut fallback ke cache lokal
            }
          }

          if (matchedMap.size < limit && guild.members?.cache) {
            const needle = query.toLowerCase();
            for (const m of guild.members.cache.values()) {
              if (matchedMap.size >= limit) break;
              if (!matchesMemberFilter(m)) continue;
              const candidates = [m.id, m.user?.username, m.user?.globalName, m.displayName]
                .filter(Boolean)
                .map((v) => String(v).toLowerCase());
              if (candidates.some((c) => c.includes(needle))) {
                matchedMap.set(String(m.id), m);
              }
            }
          }
        } else if (requestedIds.length === 0) {
          if (guild.members?.cache && guild.members.cache.size > 0) {
            for (const m of guild.members.cache.values()) {
              if (matchedMap.size >= limit) break;
              if (matchesMemberFilter(m)) {
                matchedMap.set(String(m.id), m);
              }
            }
          }
          if (
            matchedMap.size === 0 &&
            typeof guild.members?.list === 'function' &&
            (onlyBots || !guild.members?.cache || guild.members.cache.size === 0)
          ) {
            try {
              const listed = await guild.members.list({ limit: onlyBots ? 100 : limit });
              for (const m of listed?.values?.() || []) {
                if (matchedMap.size >= limit) break;
                if (matchesMemberFilter(m)) {
                  matchedMap.set(String(m.id), m);
                }
              }
            } catch {
              // Abaikan bila intent members belum tersedia
            }
          }
        }

        return {
          ok: true,
          data: {
            guildId: String(guild.id),
            members: [...matchedMap.values()].slice(0, limit).map(serializeMember),
          },
        };
      }

      case 'musicSessions': {
        const sessions = musicActions.getAllActiveMusicSessions();
        return {
          ok: true,
          data: {
            botOnline: true,
            sessions,
          },
        };
      }

      case 'musicAction': {
        const guildId = String(params?.guildId || '').trim();
        const subAction = String(params?.action || '').trim().toLowerCase();

        if (!guildId) {
          return {
            ok: false,
            error: { code: 'VALIDATION_ERROR', message: 'guildId wajib diisi.' },
          };
        }

        if (!['pause', 'resume', 'skip', 'stop', 'set_volume', 'set_loop'].includes(subAction)) {
          return {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: `Aksi musik "${subAction}" tidak dikenal.`,
            },
          };
        }

        let res;
        switch (subAction) {
          case 'pause':
            res = musicActions.pauseMusicInGuild(guildId);
            break;
          case 'resume':
            res = musicActions.resumeMusicInGuild(guildId);
            break;
          case 'skip':
            res = musicActions.skipMusicInGuild(guildId);
            break;
          case 'stop': {
            const stopRes = musicActions.stopMusicPlayback(guildId);
            res = stopRes.had_active
              ? { ok: true, action: 'stop_music', stopped: true }
              : { ok: false, error: 'Tidak ada lagu yang sedang diputar di server ini.' };
            break;
          }
          case 'set_volume': {
            const vol = Number(params?.volume);
            if (!Number.isInteger(vol) || vol < 0 || vol > 150) {
              return {
                ok: false,
                error: {
                  code: 'VALIDATION_ERROR',
                  message: 'Volume harus bilangan bulat antara 0 sampai 150.',
                },
              };
            }
            res = musicActions.setMusicVolumeInGuild(guildId, vol);
            break;
          }
          case 'set_loop': {
            const mode = String(params?.mode || '').trim().toLowerCase();
            if (!['off', 'track', 'queue'].includes(mode)) {
              return {
                ok: false,
                error: {
                  code: 'VALIDATION_ERROR',
                  message: 'Mode loop harus salah satu dari off, track, atau queue.',
                },
              };
            }
            res = musicActions.setMusicLoopInGuild(guildId, mode);
            break;
          }
        }

        if (!res?.ok) {
          return {
            ok: false,
            error: {
              code: 'MUSIC_ACTION_FAILED',
              message: res?.error || 'Gagal menjalankan aksi musik.',
            },
          };
        }

        return {
          ok: true,
          data: res,
        };
      }

      case 'clearHistory': {
        const channelId = params?.channelId ? String(params.channelId).trim() : null;
        const result = clearHistory(channelId);
        return {
          ok: true,
          data: result,
        };
      }

      case 'getRuntimeHistory': {
        const rawChannelId = params?.channelId;
        const channelId =
          rawChannelId !== undefined && rawChannelId !== null && String(rawChannelId).trim() !== ''
            ? String(rawChannelId).trim()
            : null;
        if (channelId && !SAFE_ID_REGEX.test(channelId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Format channelId tidak valid.',
              details: { field: 'channelId' },
            },
          };
        }

        const channels = getHistoriesSnapshot(channelId) || [];
        const stats = getHistoryStats?.() || { trackedChannels: channels.length };
        return {
          ok: true,
          data: {
            trackedChannels: stats.trackedChannels ?? channels.length,
            channelId,
            channels,
          },
        };
      }

      case 'updateRuntimeHistory': {
        const channelId = typeof params?.channelId === 'string' ? params.channelId.trim() : '';
        if (!channelId || !SAFE_ID_REGEX.test(channelId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'channelId wajib diisi dengan format yang valid.',
              details: { field: 'channelId' },
            },
          };
        }

        const index = params?.index;
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'index harus berupa bilangan bulat non-negatif.',
              details: { field: 'index' },
            },
          };
        }

        const res = updateHistoryMessage(channelId, index, params?.content);
        if (!res?.ok) {
          const status = res?.code === 'HISTORY_CHANNEL_NOT_FOUND' ? 404 : 400;
          return {
            ok: false,
            status,
            error: {
              code: res?.code || 'VALIDATION_ERROR',
              message: res?.message || 'Gagal memperbarui runtime history.',
              details: res?.details || {},
            },
          };
        }

        return {
          ok: true,
          data: {
            channelId: res.channelId,
            messageCount: res.messageCount,
            updatedMessage: res.updatedMessage,
            messages: res.messages,
          },
        };
      }

      case 'channelMessages': {
        const channelId = typeof params?.channelId === 'string' ? params.channelId.trim() : '';
        if (!channelId || !SAFE_ID_REGEX.test(channelId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'channelId wajib berupa ID Discord 17-20 digit atau ID channel valid.',
              details: { field: 'channelId' },
            },
          };
        }

        const rawBefore = params?.before;
        const before =
          rawBefore !== undefined && rawBefore !== null && String(rawBefore).trim() !== ''
            ? String(rawBefore).trim()
            : null;
        if (before && (typeof rawBefore !== 'string' || !SAFE_ID_REGEX.test(before))) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Format parameter before tidak valid.',
              details: { field: 'before' },
            },
          };
        }

        const parsedLimit = Number.parseInt(params?.limit, 10);
        const clampedLimit = Number.isFinite(parsedLimit)
          ? Math.min(Math.max(parsedLimit, 1), 100)
          : 40;

        const channel = await resolveChannel(client, channelId);
        const channelCheck = validateGuildTextChannel(channel, channelId);
        if (!channelCheck.ok) return channelCheck;

        const permCheck = checkChannelPermissions(
          channel,
          [
            { flag: PermissionFlagsBits.ViewChannel, label: 'ViewChannel' },
            { flag: PermissionFlagsBits.ReadMessageHistory, label: 'ReadMessageHistory' },
          ],
          'membaca riwayat pesan'
        );
        if (!permCheck.ok) return permCheck;

        let fetchedRaw;
        try {
          fetchedRaw = await channel.messages.fetch({
            limit: clampedLimit,
            ...(before ? { before } : {}),
          });
        } catch (err) {
          return mapDiscordApiError(err, 'Gagal mengambil pesan channel dari Discord.');
        }

        const fetchedList =
          typeof fetchedRaw?.values === 'function'
            ? [...fetchedRaw.values()].filter(Boolean)
            : Array.isArray(fetchedRaw)
              ? fetchedRaw.filter(Boolean)
              : [];
        const fetchedCount =
          typeof fetchedRaw?.size === 'number' ? fetchedRaw.size : fetchedList.length;
        const fetchedById = new Map(fetchedList.map((m) => [String(m.id), m]));

        const sorted = [...fetchedList].sort(compareMessagesChronological);
        const messages = sorted.map((msg) =>
          serializeDiscordMessage(msg, { channel, client, fetchedById })
        );

        return {
          ok: true,
          data: {
            channelId: String(channel.id),
            channelName: channel.name || String(channel.id),
            guildId: String(channel.guild.id),
            guildName: channel.guild.name || String(channel.guild.id),
            messages,
            hasMore: fetchedCount >= clampedLimit,
            oldestId: messages[0]?.id || null,
          },
        };
      }

      case 'editBotMessage': {
        const channelId = typeof params?.channelId === 'string' ? params.channelId.trim() : '';
        if (!channelId || !SAFE_ID_REGEX.test(channelId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'channelId wajib diisi dengan format yang valid.',
              details: { field: 'channelId' },
            },
          };
        }

        const messageId = typeof params?.messageId === 'string' ? params.messageId.trim() : '';
        if (!messageId || !SAFE_ID_REGEX.test(messageId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'messageId wajib diisi dengan format yang valid.',
              details: { field: 'messageId' },
            },
          };
        }

        const contentCheck = validateDiscordContent(params?.content);
        if (!contentCheck.ok) return contentCheck;

        const channel = await resolveChannel(client, channelId);
        const channelCheck = validateGuildTextChannel(channel, channelId);
        if (!channelCheck.ok) return channelCheck;

        const permCheck = checkChannelPermissions(
          channel,
          [{ flag: PermissionFlagsBits.ViewChannel, label: 'ViewChannel' }],
          'mengakses channel'
        );
        if (!permCheck.ok) return permCheck;

        const msgRes = await resolveMessage(channel, messageId);
        if (!msgRes.ok) return msgRes;

        const targetMsg = msgRes.message;
        const botUserId = client?.user?.id ? String(client.user.id) : '';
        const authorId = targetMsg.author?.id ? String(targetMsg.author.id) : '';
        if (!botUserId || authorId !== botUserId) {
          return {
            ok: false,
            status: 403,
            error: {
              code: 'ONLY_SELF_MESSAGE_EDITABLE',
              message: 'Hanya pesan yang dikirim oleh Aisyah sendiri yang dapat diedit.',
            },
          };
        }

        let updatedMsg;
        try {
          updatedMsg = await targetMsg.edit({
            content: contentCheck.content,
            allowedMentions: { parse: [] },
          });
        } catch (err) {
          return mapDiscordApiError(err, 'Gagal mengedit pesan di Discord.');
        }

        return {
          ok: true,
          data: {
            message: serializeDiscordMessage(updatedMsg || targetMsg, { channel, client }),
          },
        };
      }

      case 'sendBotMessage': {
        const channelId = typeof params?.channelId === 'string' ? params.channelId.trim() : '';
        if (!channelId || !SAFE_ID_REGEX.test(channelId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'channelId wajib diisi dengan format yang valid.',
              details: { field: 'channelId' },
            },
          };
        }

        const contentCheck = validateDiscordContent(params?.content);
        if (!contentCheck.ok) return contentCheck;

        const rawReplyId = params?.replyToMessageId;
        let replyToMessageId = null;
        if (rawReplyId !== undefined && rawReplyId !== null && String(rawReplyId).trim() !== '') {
          if (typeof rawReplyId !== 'string' || !SNOWFLAKE_REGEX.test(rawReplyId.trim())) {
            return {
              ok: false,
              status: 400,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'replyToMessageId harus berupa ID pesan Discord 17-20 digit.',
                details: { field: 'replyToMessageId' },
              },
            };
          }
          replyToMessageId = rawReplyId.trim();
        }

        const channel = await resolveChannel(client, channelId);
        const channelCheck = validateGuildTextChannel(channel, channelId);
        if (!channelCheck.ok) return channelCheck;

        const sendFlag = channel.isThread?.()
          ? { flag: PermissionFlagsBits.SendMessagesInThreads, label: 'SendMessagesInThreads' }
          : { flag: PermissionFlagsBits.SendMessages, label: 'SendMessages' };
        const permCheck = checkChannelPermissions(
          channel,
          [{ flag: PermissionFlagsBits.ViewChannel, label: 'ViewChannel' }, sendFlag],
          'mengirim pesan'
        );
        if (!permCheck.ok) return permCheck;

        let sentMsg;
        try {
          sentMsg = await channel.send({
            content: contentCheck.content,
            ...(replyToMessageId
              ? { reply: { messageReference: replyToMessageId, failIfNotExists: false } }
              : {}),
            allowedMentions: { parse: [] },
          });
        } catch (err) {
          return mapDiscordApiError(err, 'Gagal mengirim pesan ke Discord.');
        }

        const serialized = sentMsg
          ? serializeDiscordMessage(sentMsg, { channel, client })
          : {
              id: '',
              channelId: String(channel.id),
              guildId: String(channel.guild.id),
              author: {
                id: String(client?.user?.id || ''),
                username: client?.user?.username || 'Aisyah',
                displayName: client?.user?.username || 'Aisyah',
                isBot: true,
                isSelf: Boolean(client?.user?.id),
              },
              content: contentCheck.content,
              cleanContent: contentCheck.content,
              createdAt: new Date().toISOString(),
              editedAt: null,
              replyTo: replyToMessageId
                ? { id: replyToMessageId, authorName: null, preview: null }
                : null,
              attachments: [],
              embedsCount: 0,
              editable: Boolean(client?.user?.id),
              deletable: Boolean(client?.user?.id),
            };

        return {
          ok: true,
          data: {
            message: serialized,
          },
        };
      }

      case 'deleteBotMessage': {
        const channelId = typeof params?.channelId === 'string' ? params.channelId.trim() : '';
        if (!channelId || !SAFE_ID_REGEX.test(channelId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'channelId wajib diisi dengan format yang valid.',
              details: { field: 'channelId' },
            },
          };
        }

        const messageId = typeof params?.messageId === 'string' ? params.messageId.trim() : '';
        if (!messageId || !SAFE_ID_REGEX.test(messageId)) {
          return {
            ok: false,
            status: 400,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'messageId wajib diisi dengan format yang valid.',
              details: { field: 'messageId' },
            },
          };
        }

        const channel = await resolveChannel(client, channelId);
        const channelCheck = validateGuildTextChannel(channel, channelId);
        if (!channelCheck.ok) return channelCheck;

        const permCheck = checkChannelPermissions(
          channel,
          [{ flag: PermissionFlagsBits.ViewChannel, label: 'ViewChannel' }],
          'mengakses channel'
        );
        if (!permCheck.ok) return permCheck;

        const msgRes = await resolveMessage(channel, messageId);
        if (!msgRes.ok) return msgRes;

        const targetMsg = msgRes.message;
        const botUserId = client?.user?.id ? String(client.user.id) : '';
        const authorId = targetMsg.author?.id ? String(targetMsg.author.id) : '';
        if (!botUserId || authorId !== botUserId) {
          return {
            ok: false,
            status: 403,
            error: {
              code: 'ONLY_SELF_MESSAGE_DELETABLE',
              message: 'Hanya pesan yang dikirim oleh Aisyah sendiri yang dapat dihapus.',
            },
          };
        }

        try {
          await targetMsg.delete();
        } catch (err) {
          return mapDiscordApiError(err, 'Gagal menghapus pesan di Discord.');
        }

        return {
          ok: true,
          data: {
            deleted: true,
            channelId: String(channel.id),
            messageId: String(targetMsg.id || messageId),
          },
        };
      }

      case 'clearImageCooldown': {
        const userId = params?.userId ? String(params.userId).trim() : null;
        const result = clearCooldown(userId);
        return {
          ok: true,
          data: result,
        };
      }

      case 'shutdown': {
        if (typeof onShutdown === 'function') {
          setImmediate(() => {
            onShutdown('IPC_SHUTDOWN');
          });
        }
        return {
          ok: true,
          data: { shuttingDown: true },
        };
      }

      default:
        return {
          ok: false,
          error: {
            code: 'UNKNOWN_ACTION',
            message: `Action IPC "${action}" tidak dikenal.`,
          },
        };
    }
  }

  function writeJsonLine(socket, payload) {
    if (socket.destroyed || !socket.writable) return;
    try {
      socket.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Abaikan jika socket sudah ditutup client
    }
  }

  function handleConnection(socket) {
    activeSockets.add(socket);
    let buffer = '';

    socket.on('close', () => {
      activeSockets.delete(socket);
    });
    socket.on('error', () => {
      activeSockets.delete(socket);
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > MAX_IPC_LINE_BYTES) {
        writeJsonLine(socket, {
          id: null,
          ok: false,
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'Ukuran request IPC melebihi batas.' },
        });
        socket.destroy();
        return;
      }

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (rawLine) {
          processLine(socket, rawLine);
        }

        newlineIdx = buffer.indexOf('\n');
      }
    });
  }

  async function processLine(socket, rawLine) {
    let req;
    try {
      req = JSON.parse(rawLine);
    } catch {
      writeJsonLine(socket, {
        id: null,
        ok: false,
        error: { code: 'BAD_REQUEST', message: 'Format NDJSON request tidak valid.' },
      });
      return;
    }

    const requestId = req?.id ?? null;
    const action = req?.action;
    if (typeof action !== 'string' || !action.trim()) {
      writeJsonLine(socket, {
        id: requestId,
        ok: false,
        error: { code: 'BAD_REQUEST', message: 'Field action wajib diisi.' },
      });
      return;
    }

    try {
      const result = await handleAction(action.trim(), req?.params || {});
      writeJsonLine(socket, {
        id: requestId,
        ...result,
      });
    } catch (err) {
      writeJsonLine(socket, {
        id: requestId,
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: err?.message || 'Terjadi kesalahan internal pada IPC server.',
        },
      });
    }
  }

  async function start() {
    if (started) return { socketPath: resolvedSocketPath };
    closing = false;

    await fs.mkdir(path.dirname(resolvedSocketPath), { recursive: true, mode: 0o700 });

    let existingStat = null;
    try {
      existingStat = await fs.lstat(resolvedSocketPath);
    } catch {
      existingStat = null;
    }

    if (existingStat) {
      const alive = await checkExistingSocket(resolvedSocketPath);
      if (alive) {
        throw new Error(`Socket IPC ${resolvedSocketPath} sedang aktif digunakan proses lain.`);
      }
      await fs.unlink(resolvedSocketPath).catch(() => {});
    }

    server = net.createServer(handleConnection);

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server?.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server?.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(resolvedSocketPath);
    });

    await fs.chmod(resolvedSocketPath, 0o600);
    server.on('error', (err) => {
      if (!closing) {
        console.error('[Bot IPC Error]', err?.message || err);
      }
    });

    started = true;
    return { socketPath: resolvedSocketPath };
  }

  async function stop() {
    if (closing) return;
    closing = true;
    started = false;

    for (const sock of activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    activeSockets.clear();

    if (server) {
      const currentServer = server;
      server = null;
      await new Promise((resolve) => {
        currentServer.close(() => resolve());
      });
    }

    await fs.unlink(resolvedSocketPath).catch(() => {});
  }

  return {
    socketPath: resolvedSocketPath,
    start,
    stop,
    handleAction,
  };
}
