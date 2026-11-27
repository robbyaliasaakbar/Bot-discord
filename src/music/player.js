import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits } from 'discord.js';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
} from '@discordjs/voice';

const execFileAsync = promisify(execFile);

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const localYtdlpPath = path.join(projectRoot, 'bin', 'yt-dlp');

const MAX_QUEUE_SIZE = 50;
const MAX_PLAYLIST_IMPORT = 10;
const MUSIC_CTRL_PREFIX = 'music_ctrl:';

const defaultVoiceDeps = {
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
};

const guildMusicStates = new Map();

export function getDefaultYtdlpPath() {
  return process.env.YTDLP_PATH?.trim() || (fs.existsSync(localYtdlpPath) ? localYtdlpPath : 'yt-dlp');
}

export function getDefaultFfmpegPath() {
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
}

export function formatDuration(seconds, isLive = false) {
  if (isLive) return 'LIVE';
  if (seconds === undefined || seconds === null || Number.isNaN(Number(seconds))) {
    return 'Tidak diketahui';
  }
  const total = Math.max(0, Math.floor(Number(seconds)));
  if (total === 0) return '0:00';
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function isDisallowedHost(hostname) {
  const host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) return isDisallowedHost(mapped);
    }
    return false;
  }

  return false;
}

export function validateMusicInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Judul lagu atau URL belum disebutkan.' };
  }
  if (trimmed.length > 500) {
    return { ok: false, error: 'Query atau URL terlalu panjang (maksimal 500 karakter).' };
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, error: 'Format URL tidak valid.' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Hanya URL http:// atau https:// yang diizinkan.' };
    }

    if (parsed.username || parsed.password) {
      return { ok: false, error: 'URL tidak boleh mengandung username atau password.' };
    }

    if (isDisallowedHost(parsed.hostname)) {
      return { ok: false, error: 'URL mengarah ke alamat lokal/privat yang tidak diizinkan.' };
    }

    return { ok: true, isUrl: true, value: parsed.toString() };
  }

  return { ok: true, isUrl: false, value: trimmed };
}

export function parseMusicControlCustomId(customId) {
  const raw = String(customId || '');
  if (!raw.startsWith(MUSIC_CTRL_PREFIX)) return null;
  const action = raw.slice(MUSIC_CTRL_PREFIX.length);
  if (['toggle_pause', 'skip', 'stop', 'loop', 'queue'].includes(action)) {
    return action;
  }
  return null;
}

export function buildMusicControlRow(guildId) {
  const state = guildMusicStates.get(guildId);
  const paused = Boolean(state?.paused);
  const loopMode = state?.loopMode || 'off';
  const loopLabel =
    loopMode === 'track' ? 'Loop: Lagu' : loopMode === 'queue' ? 'Loop: Queue' : 'Loop: Off';

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${MUSIC_CTRL_PREFIX}toggle_pause`)
      .setLabel(paused ? 'Resume' : 'Pause')
      .setEmoji(paused ? '▶️' : '⏸️')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`${MUSIC_CTRL_PREFIX}skip`)
      .setLabel('Skip')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${MUSIC_CTRL_PREFIX}stop`)
      .setLabel('Stop')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`${MUSIC_CTRL_PREFIX}loop`)
      .setLabel(loopLabel)
      .setEmoji('🔁')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${MUSIC_CTRL_PREFIX}queue`)
      .setLabel('Queue')
      .setEmoji('📜')
      .setStyle(ButtonStyle.Secondary)
  );
}

export async function resolveTracksWithYtdlp(
  validatedInput,
  { ytdlpPath = getDefaultYtdlpPath(), requestedById, requestedByName }
) {
  const isDedicatedPlaylist =
    validatedInput.isUrl &&
    /youtube\.com\/playlist/i.test(validatedInput.value);

  const targetArg = validatedInput.isUrl
    ? validatedInput.value
    : `ytsearch1:${validatedInput.value}`;

  const args = [
    '--no-warnings',
    '--no-update',
    '--js-runtimes',
    'node',
    '--dump-single-json',
    ...(isDedicatedPlaylist
      ? ['--flat-playlist', '--playlist-end', String(MAX_PLAYLIST_IMPORT)]
      : ['--no-playlist']),
    '-f',
    'bestaudio[acodec=opus]/bestaudio/best',
    '--',
    targetArg,
  ];

  let stdout;
  try {
    const result = await execFileAsync(ytdlpPath, args, {
      timeout: 25_000,
      maxBuffer: 6 * 1024 * 1024,
    });
    stdout = result.stdout;
  } catch (err) {
    const detail = err?.stderr?.toString()?.trim()?.split('\n').pop() || err?.message || 'gagal';
    throw new Error(`Gagal mencari lagu lewat yt-dlp: ${detail}`);
  }

  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error('Hasil pencarian lagu tidak dapat dibaca.');
  }

  const rawEntries =
    data?._type === 'playlist' && Array.isArray(data.entries) ? data.entries : [data];

  const tracks = [];
  for (const entry of rawEntries) {
    if (!entry) continue;
    let trackUrl = entry.webpage_url || entry.original_url || entry.url;
    if (!trackUrl && entry.id && entry.ie_key === 'Youtube') {
      trackUrl = `https://www.youtube.com/watch?v=${entry.id}`;
    }
    if (!trackUrl && entry.id && isDedicatedPlaylist) {
      trackUrl = `https://www.youtube.com/watch?v=${entry.id}`;
    }
    if (!trackUrl) continue;

    // Jika hasil berupa URL media langsung atau halaman web, validasi ulang terhadap SSRF
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trackUrl)) {
      const check = validateMusicInput(trackUrl);
      if (!check.ok) continue;
      trackUrl = check.value;
    }

    const isLive = Boolean(entry.is_live);
    const durationSeconds =
      typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? entry.duration
        : null;

    tracks.push({
      title: String(entry.title || 'Lagu Tanpa Judul').slice(0, 140),
      url: trackUrl,
      durationSeconds,
      durationText: formatDuration(durationSeconds, isLive),
      author: entry.uploader || entry.channel || entry.artist || null,
      isLive,
      requestedById,
      requestedByName,
    });
  }

  if (tracks.length === 0) {
    throw new Error('Tidak ditemukan lagu yang cocok dengan pencarian tersebut.');
  }

  return tracks;
}

function defaultStreamFactory(track, volume, { ytdlpPath, ffmpegPath, voiceDeps }) {
  const ytdlp = spawn(
    ytdlpPath,
    [
      '--no-warnings',
      '--no-update',
      '--no-playlist',
      '--js-runtimes',
      'node',
      '-f',
      'bestaudio[acodec=opus]/bestaudio/best',
      '-o',
      '-',
      '--',
      track.url,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const ffmpeg = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-analyzeduration',
      '0',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      'pipe:1',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );

  let ytdlpErr = '';
  let ffmpegErr = '';
  let cleaned = false;

  ytdlp.stderr.on('data', (chunk) => {
    ytdlpErr = (ytdlpErr + chunk.toString()).slice(-800);
  });
  ffmpeg.stderr.on('data', (chunk) => {
    ffmpegErr = (ffmpegErr + chunk.toString()).slice(-800);
  });

  ytdlp.stdout.on('error', () => {});
  ffmpeg.stdin.on('error', () => {});
  ffmpeg.stdout.on('error', () => {});
  ytdlp.on('error', (err) => {
    ytdlpErr = err?.message || 'yt-dlp error';
    try {
      ffmpeg.stdin.end();
    } catch {
      // ignore
    }
  });
  ffmpeg.on('error', (err) => {
    ffmpegErr = err?.message || 'ffmpeg error';
  });

  ytdlp.stdout.pipe(ffmpeg.stdin);

  const resource = voiceDeps.createAudioResource(ffmpeg.stdout, {
    inputType: voiceDeps.StreamType.Raw,
    inlineVolume: true,
    metadata: track,
  });

  resource.volume?.setVolume(Math.max(0, volume) / 100);

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      ytdlp.stdout.unpipe(ffmpeg.stdin);
    } catch {
      // ignore
    }
    for (const proc of [ytdlp, ffmpeg]) {
      if (proc.exitCode === null && !proc.killed) {
        try {
          proc.kill('SIGTERM');
          const killTimer = setTimeout(() => {
            if (proc.exitCode === null) {
              try {
                proc.kill('SIGKILL');
              } catch {
                // ignore
              }
            }
          }, 1500);
          killTimer.unref?.();
        } catch {
          // ignore
        }
      }
    }
  };

  resource.playStream.once('close', cleanup);

  return {
    resource,
    cleanup,
    getError: () => {
      const msg = (ytdlpErr || ffmpegErr).trim();
      if (!msg) return null;
      return msg.split('\n').pop()?.slice(0, 220) || msg;
    },
  };
}

function getOrCreateGuildState(guild, { voiceDeps = defaultVoiceDeps, streamFactory = defaultStreamFactory } = {}) {
  let state = guildMusicStates.get(guild.id);
  if (state) return state;

  const player = voiceDeps.createAudioPlayer({
    behaviors: {
      noSubscriber: voiceDeps.NoSubscriberBehavior.Pause,
      maxMissedFrames: 50,
    },
  });

  state = {
    guildId: guild.id,
    guild,
    textChannel: null,
    player,
    queue: [],
    current: null,
    volume: 100,
    loopMode: 'off',
    paused: false,
    playToken: 0,
    hasStartedPlaying: false,
    suppressNextIdle: false,
    activeResource: null,
    activeCleanup: null,
    activeGetError: null,
    ytdlpPath: getDefaultYtdlpPath(),
    ffmpegPath: getDefaultFfmpegPath(),
    voiceDeps,
    streamFactory,
  };

  player.on(voiceDeps.AudioPlayerStatus.Playing, () => {
    state.hasStartedPlaying = true;
    state.paused = false;
  });

  player.on(voiceDeps.AudioPlayerStatus.Paused, () => {
    state.paused = true;
  });

  player.on(voiceDeps.AudioPlayerStatus.Idle, async () => {
    const finishedTrack = state.current;
    const started = state.hasStartedPlaying;
    const errMessage = state.activeGetError?.();

    state.activeCleanup?.();
    state.activeCleanup = null;
    state.activeResource = null;
    state.activeGetError = null;

    if (state.suppressNextIdle) {
      state.suppressNextIdle = false;
      return;
    }

    if (!started && finishedTrack) {
      if (state.textChannel) {
        await state.textChannel
          .send({
            content: `⚠️ Aduh, lagu **${finishedTrack.title}** gagal aku puter nih${errMessage ? `: ${errMessage}` : '.'}`,
            allowedMentions: { parse: [] },
          })
          .catch(() => {});
      }
    } else if (started && finishedTrack) {
      if (state.loopMode === 'track') {
        state.queue.unshift(finishedTrack);
      } else if (state.loopMode === 'queue') {
        state.queue.push(finishedTrack);
      }
    }

    const nextTrack = startNextTrack(state);
    if (nextTrack && state.textChannel) {
      await state.textChannel
        .send({
          content: `🎵 **Lanjut muter:** **${nextTrack.title}** (${nextTrack.durationText}) — request-nya **${nextTrack.requestedByName}** ✨`,
          components: [buildMusicControlRow(guild.id)],
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    } else if (!nextTrack && started && state.textChannel) {
      await state.textChannel
        .send({
          content: '🎵 Semua lagu di antrean udah kelar aku puterin ya, tinggal nambahin lagi kalau belum puas~ 🥂',
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }
  });

  player.on('error', async (err) => {
    console.error('[Music Player Error]', err?.message || err);
    const failedTrack = state.current;
    state.activeCleanup?.();
    state.activeCleanup = null;
    state.activeResource = null;
    state.activeGetError = null;

    if (state.textChannel && failedTrack) {
      await state.textChannel
        .send({
          content: `⚠️ Lagu **${failedTrack.title}** lagi rewel nih pas diputer: ${err?.message || 'ada gangguan teknis'}`,
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }

    const nextTrack = startNextTrack(state);
    if (nextTrack && state.textChannel) {
      await state.textChannel
        .send({
          content: `🎵 **Lanjut ke:** **${nextTrack.title}** (${nextTrack.durationText}) ✨`,
          components: [buildMusicControlRow(guild.id)],
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }
  });

  guildMusicStates.set(guild.id, state);
  return state;
}

function startNextTrack(state) {
  state.playToken += 1;
  state.activeCleanup?.();
  state.activeCleanup = null;
  state.activeResource = null;
  state.activeGetError = null;
  state.hasStartedPlaying = false;
  state.paused = false;

  if (state.queue.length === 0) {
    state.current = null;
    return null;
  }

  const next = state.queue.shift();
  state.current = next;

  const streamed = state.streamFactory(next, state.volume, {
    ytdlpPath: state.ytdlpPath,
    ffmpegPath: state.ffmpegPath,
    voiceDeps: state.voiceDeps,
  });

  state.activeResource = streamed.resource;
  state.activeCleanup = streamed.cleanup;
  state.activeGetError = streamed.getError;
  state.player.play(streamed.resource);

  return next;
}

export async function connectBotToVoice({
  guild,
  targetChannel,
  botMember,
  selfDeaf = true,
  selfMute = false,
  voiceDeps = defaultVoiceDeps,
}) {
  const perms = targetChannel.permissionsFor?.(botMember);
  if (
    perms &&
    (!perms.has(PermissionFlagsBits.ViewChannel) ||
      !perms.has(PermissionFlagsBits.Connect) ||
      !perms.has(PermissionFlagsBits.Speak))
  ) {
    return {
      ok: false,
      error: `Aisyah belum dikasih izin View Channel, Connect, atau Speak di voice channel #${targetChannel.name} nih.`,
    };
  }

  if (
    targetChannel.type === ChannelType.GuildVoice &&
    targetChannel.userLimit > 0 &&
    !targetChannel.members?.has(botMember.id) &&
    (targetChannel.members?.size ?? 0) >= targetChannel.userLimit &&
    !perms?.has(PermissionFlagsBits.MoveMembers)
  ) {
    return {
      ok: false,
      error: `Voice channel #${targetChannel.name} lagi penuh (${targetChannel.userLimit} orang), nggak muat buat Aisyah masuk~`,
    };
  }

  const existing = voiceDeps.getVoiceConnection(guild.id);
  if (
    existing &&
    existing.joinConfig?.channelId === targetChannel.id &&
    existing.state?.status === voiceDeps.VoiceConnectionStatus.Ready
  ) {
    return { ok: true, connection: existing, alreadyConnected: true };
  }

  const connection = voiceDeps.joinVoiceChannel({
    channelId: targetChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf,
    selfMute,
  });

  if (!connection._aisyahBound && typeof connection.on === 'function') {
    connection._aisyahBound = true;
    connection.on('error', (err) => {
      console.error('[Voice Error]', err?.message || err);
    });
    connection.on(voiceDeps.VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          voiceDeps.entersState(connection, voiceDeps.VoiceConnectionStatus.Signalling, 5_000),
          voiceDeps.entersState(connection, voiceDeps.VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        stopMusicPlayback(guild.id);
        if (connection.state?.status !== voiceDeps.VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
      }
    });
  }

  try {
    await voiceDeps.entersState(connection, voiceDeps.VoiceConnectionStatus.Ready, 15_000);
  } catch {
    if (connection.state?.status !== voiceDeps.VoiceConnectionStatus.Destroyed) {
      connection.destroy();
    }
    return {
      ok: false,
      error: `Gagal masuk ke voice channel #${targetChannel.name} nih (koneksi voice-nya timeout).`,
    };
  }

  return { ok: true, connection, alreadyConnected: false };
}

export async function checkVoiceControlPermission({
  guild,
  invokerId,
  isAdmin,
  voiceDeps = defaultVoiceDeps,
}) {
  const state = guildMusicStates.get(guild.id);
  const existing = voiceDeps.getVoiceConnection(guild.id);
  const botMember = guild.members.me || (await guild.members.fetchMe());
  const botVoice = await botMember.voice.fetch(true).catch(() => botMember.voice);
  const botChannelId = botVoice?.channelId || existing?.joinConfig?.channelId || null;

  if (!botChannelId && !state?.current) {
    return { ok: false, error: 'Lagi nggak ada lagu yang aku puter di server ini kok.' };
  }

  if (isAdmin) {
    return { ok: true, botChannelId };
  }

  const invokerMember = await guild.members.fetch(invokerId).catch(() => null);
  if (!invokerMember) {
    return { ok: false, error: 'Aku nggak nemu data kamu di server ini deh.' };
  }

  const invokerVoice = await invokerMember.voice.fetch(true).catch(() => invokerMember.voice);
  if (botChannelId && invokerVoice?.channelId !== botChannelId) {
    const botChannelName = botVoice?.channel?.name;
    return {
      ok: false,
      error: botChannelName
        ? `Sini masuk ke voice channel #${botChannelName} dulu dong kalau mau ngatur musiknya~`
        : 'Masuk ke voice channel yang sama kayak Aisyah dulu ya kalau mau ngatur musiknya~',
    };
  }

  return { ok: true, botChannelId };
}

export async function playMusicInGuild({
  guild,
  textChannel,
  invokerMember,
  invokerName,
  isAdmin,
  query,
  volume,
  voiceDeps = defaultVoiceDeps,
  trackResolver = resolveTracksWithYtdlp,
  streamFactory = defaultStreamFactory,
}) {
  const validated = validateMusicInput(query);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const botMember = guild.members.me || (await guild.members.fetchMe());
  const botVoice = await botMember.voice.fetch(true).catch(() => botMember.voice);
  const existingConn = voiceDeps.getVoiceConnection(guild.id);
  const currentBotChannelId = botVoice?.channelId || existingConn?.joinConfig?.channelId || null;

  const invokerVoice = await invokerMember.voice.fetch(true).catch(() => invokerMember.voice);
  const state = getOrCreateGuildState(guild, { voiceDeps, streamFactory });
  state.textChannel = textChannel || state.textChannel;

  if (volume !== undefined) {
    const parsedVol = Number(volume);
    if (!Number.isInteger(parsedVol) || parsedVol < 0 || parsedVol > 150) {
      return { ok: false, error: 'Volume harus bilangan bulat antara 0 sampai 150.' };
    }
    state.volume = parsedVol;
    state.activeResource?.volume?.setVolume(parsedVol / 100);
  }

  let targetVoiceChannel = null;
  if (currentBotChannelId) {
    if (invokerVoice?.channelId) {
      if (invokerVoice.channelId === currentBotChannelId) {
        targetVoiceChannel =
          invokerVoice.channel ||
          botVoice?.channel ||
          (await guild.channels.fetch(currentBotChannelId).catch(() => null));
      } else if (!state.current && state.queue.length === 0) {
        // Bot sedang diam di voice lain, pindah ke voice pengirim
        targetVoiceChannel =
          invokerVoice.channel ||
          (await guild.channels.fetch(invokerVoice.channelId).catch(() => null));
      } else if (isAdmin) {
        targetVoiceChannel =
          botVoice?.channel ||
          (await guild.channels.fetch(currentBotChannelId).catch(() => null));
      } else {
        const botChannelName = botVoice?.channel?.name || 'voice channel Aisyah';
        return {
          ok: false,
          error: `Aku lagi muter musik di #${botChannelName} nih. Sini join ke channel itu dulu biar bisa ikut request!`,
        };
      }
    } else if (isAdmin) {
      targetVoiceChannel =
        botVoice?.channel ||
        (await guild.channels.fetch(currentBotChannelId).catch(() => null));
    } else {
      return {
        ok: false,
        error: 'Masuk ke voice channel dulu dong sebelum request lagu~',
      };
    }
  } else {
    if (!invokerVoice?.channelId) {
      return {
        ok: false,
        error: 'Masuk ke voice channel dulu dong manis, nanti aku nyusul sekalian puterin lagunya! 😘',
      };
    }
    targetVoiceChannel =
      invokerVoice.channel || (await guild.channels.fetch(invokerVoice.channelId).catch(() => null));
  }

  if (!targetVoiceChannel) {
    return { ok: false, error: 'Voice channel tujuannya nggak ketemu nih.' };
  }

  if (!isAdmin) {
    const invokerPerms = targetVoiceChannel.permissionsFor?.(invokerMember);
    if (
      invokerPerms &&
      (!invokerPerms.has(PermissionFlagsBits.ViewChannel) ||
        !invokerPerms.has(PermissionFlagsBits.Connect))
    ) {
      return {
        ok: false,
        error: `Kamu nggak punya izin akses atau Connect ke voice channel #${targetVoiceChannel.name} nih.`,
      };
    }
  }

  if (state.queue.length >= MAX_QUEUE_SIZE) {
    return {
      ok: false,
      error: `Antrean lagunya udah penuh banget nih (maksimal ${MAX_QUEUE_SIZE} lagu).`,
    };
  }

  let tracks;
  try {
    tracks = await trackResolver(validated, {
      ytdlpPath: state.ytdlpPath,
      requestedById: invokerMember.id,
      requestedByName: invokerName,
    });
  } catch (err) {
    return { ok: false, error: err?.message || 'Gagal mencari lagu.' };
  }

  const connResult = await connectBotToVoice({
    guild,
    targetChannel: targetVoiceChannel,
    botMember,
    selfDeaf: true,
    selfMute: false,
    voiceDeps,
  });
  if (!connResult.ok) {
    return connResult;
  }

  connResult.connection.subscribe?.(state.player);

  const availableSlots = MAX_QUEUE_SIZE - state.queue.length;
  const acceptedTracks = tracks.slice(0, Math.max(1, availableSlots));

  const wasIdle = !state.current;
  state.queue.push(...acceptedTracks);

  if (wasIdle) {
    const startedTrack = startNextTrack(state);
    return {
      ok: true,
      action: 'play_music',
      started_immediately: true,
      voice_channel: { id: targetVoiceChannel.id, name: targetVoiceChannel.name },
      track: {
        title: startedTrack.title,
        url: startedTrack.url,
        duration: startedTrack.durationText,
        author: startedTrack.author,
      },
      queued_extra: acceptedTracks.length - 1,
      volume: state.volume,
      show_controls: true,
    };
  }

  return {
    ok: true,
    action: 'play_music',
    started_immediately: false,
    voice_channel: { id: targetVoiceChannel.id, name: targetVoiceChannel.name },
    added_count: acceptedTracks.length,
    tracks: acceptedTracks.map((t) => ({
      title: t.title,
      url: t.url,
      duration: t.durationText,
    })),
    queue_position: state.queue.length - acceptedTracks.length + 1,
    volume: state.volume,
    show_controls: true,
  };
}

export function pauseMusicInGuild(guildId) {
  const state = guildMusicStates.get(guildId);
  if (!state?.current) {
    return { ok: false, error: 'Lagi nggak ada lagu yang aku puter kok.' };
  }
  if (state.paused) {
    return { ok: false, error: `Lagu **${state.current.title}** emang udah lagi di-pause dari tadi~` };
  }
  state.player.pause(true);
  state.paused = true;
  return {
    ok: true,
    action: 'pause_music',
    title: state.current.title,
  };
}

export function resumeMusicInGuild(guildId) {
  const state = guildMusicStates.get(guildId);
  if (!state?.current) {
    return { ok: false, error: 'Lagi nggak ada lagu yang di-pause kok.' };
  }
  if (!state.paused) {
    return { ok: false, error: `Lagu **${state.current.title}** lagi jalan terus kok, nggak di-pause~` };
  }
  state.player.unpause();
  state.paused = false;
  return {
    ok: true,
    action: 'resume_music',
    title: state.current.title,
  };
}

export function skipMusicInGuild(guildId) {
  const state = guildMusicStates.get(guildId);
  if (!state?.current) {
    return { ok: false, error: 'Lagi nggak ada lagu yang diputer buat di-skip nih.' };
  }

  const skipped = state.current;
  // Jika mode loop per lagu, skip tetap melompat ke lagu berikutnya
  if (state.loopMode === 'queue') {
    state.queue.push(skipped);
  }

  state.suppressNextIdle = true;
  state.player.stop(true);
  const next = startNextTrack(state);

  return {
    ok: true,
    action: 'skip_music',
    skipped_title: skipped.title,
    next_track: next
      ? { title: next.title, duration: next.durationText, requested_by: next.requestedByName }
      : null,
    show_controls: Boolean(next),
  };
}

export function stopMusicPlayback(guildId) {
  const state = guildMusicStates.get(guildId);
  if (!state) {
    return { ok: false, had_active: false };
  }

  const hadActive = Boolean(state.current || state.queue.length > 0);
  state.queue.length = 0;
  state.current = null;
  state.paused = false;
  state.loopMode = 'off';
  state.playToken += 1;

  if (state.player.state?.status !== state.voiceDeps.AudioPlayerStatus.Idle) {
    state.suppressNextIdle = true;
    state.player.stop(true);
  }

  state.activeCleanup?.();
  state.activeCleanup = null;
  state.activeResource = null;
  state.activeGetError = null;

  return { ok: true, had_active: hadActive };
}

export function setMusicVolumeInGuild(guildId, volume) {
  const vol = Number(volume);
  if (!Number.isInteger(vol) || vol < 0 || vol > 150) {
    return { ok: false, error: 'Volume harus angka bulat antara 0 sampai 150 ya.' };
  }
  const state = guildMusicStates.get(guildId);
  if (!state) {
    return { ok: false, error: 'Belum ada sesi musik yang aktif nih di server ini.' };
  }

  state.volume = vol;
  state.activeResource?.volume?.setVolume(vol / 100);

  return {
    ok: true,
    action: 'set_music_volume',
    volume: vol,
    current_title: state.current?.title || null,
  };
}

export function setMusicLoopInGuild(guildId, mode) {
  const normalized = String(mode || '').trim().toLowerCase();
  if (!['off', 'track', 'queue'].includes(normalized)) {
    return { ok: false, error: 'Mode loop harus pilih salah satu ya: off, track, atau queue.' };
  }
  const state = guildMusicStates.get(guildId);
  if (!state || (!state.current && state.queue.length === 0)) {
    return { ok: false, error: 'Lagi nggak ada musik yang diputer atau diantrekan nih.' };
  }
  state.loopMode = normalized;
  return {
    ok: true,
    action: 'set_music_loop',
    loop_mode: normalized,
    current_title: state.current?.title || null,
  };
}

export function cycleMusicLoopInGuild(guildId) {
  const state = guildMusicStates.get(guildId);
  if (!state || (!state.current && state.queue.length === 0)) {
    return { ok: false, error: 'Lagi nggak ada lagu yang diputer nih.' };
  }
  const order = ['off', 'track', 'queue'];
  const next = order[(order.indexOf(state.loopMode) + 1) % order.length];
  state.loopMode = next;
  return {
    ok: true,
    loop_mode: next,
  };
}

export function getMusicQueueState(guildId) {
  const state = guildMusicStates.get(guildId);
  if (!state || (!state.current && state.queue.length === 0)) {
    return {
      ok: true,
      playing: false,
      current: null,
      queue: [],
      total_queued: 0,
      volume: state?.volume ?? 100,
      loop_mode: state?.loopMode ?? 'off',
      paused: false,
    };
  }

  return {
    ok: true,
    playing: Boolean(state.current),
    paused: state.paused,
    volume: state.volume,
    loop_mode: state.loopMode,
    current: state.current
      ? {
          title: state.current.title,
          url: state.current.url,
          duration: state.current.durationText,
          requested_by: state.current.requestedByName,
        }
      : null,
    queue: state.queue.slice(0, 15).map((t, index) => ({
      position: index + 1,
      title: t.title,
      duration: t.durationText,
      requested_by: t.requestedByName,
    })),
    total_queued: state.queue.length,
  };
}

export function formatQueueText(queueState) {
  if (!queueState.current && queueState.queue.length === 0) {
    return '📜 Antrean lagunya masih kosong nih, request dong~ 🎶';
  }

  const lines = [];
  if (queueState.current) {
    const statusIcon = queueState.paused ? '⏸️' : '🎵';
    lines.push(
      `${statusIcon} **Lagi aku puterin:** **${queueState.current.title}** (${queueState.current.duration}) — request *${queueState.current.requested_by}*`
    );
  }
  lines.push(`🔊 Volume: **${queueState.volume}%** | 🔁 Loop: **${queueState.loop_mode}**`);

  if (queueState.queue.length > 0) {
    lines.push('');
    lines.push('**Antrean selanjutnya:**');
    for (const item of queueState.queue) {
      lines.push(`${item.position}. **${item.title}** (${item.duration}) — *${item.requested_by}*`);
    }
    if (queueState.total_queued > queueState.queue.length) {
      lines.push(`...dan ${queueState.total_queued - queueState.queue.length} lagu lainnya.`);
    }
  } else {
    lines.push('Antrean berikutnya masih kosong nih.');
  }

  return lines.join('\n');
}

export function stopAllMusic() {
  for (const guildId of [...guildMusicStates.keys()]) {
    stopMusicPlayback(guildId);
  }
  guildMusicStates.clear();
}
