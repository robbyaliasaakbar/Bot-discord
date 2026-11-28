/**
 * Mengambil teks pertanyaan user dengan menghapus mention bot (<@id> / <@!id>)
 * serta mengubah mention user, role, dan channel menjadi nama yang mudah dipahami AI.
 */
export function extractPrompt(message, botId) {
  let content = message.content || '';

  // Hapus mention ke bot sendiri
  const botMentionRegex = new RegExp(`<@!?${botId}>`, 'g');
  content = content.replace(botMentionRegex, '');

  // Ganti mention user lain menjadi nama tampilannya agar AI tidak melihat angka ID mentah
  if (message.mentions?.users) {
    for (const [userId, user] of message.mentions.users) {
      if (userId === botId) continue;
      const displayName =
        message.guild?.members?.cache?.get(userId)?.displayName ||
        user.globalName ||
        user.username;
      const userMentionRegex = new RegExp(`<@!?${userId}>`, 'g');
      content = content.replace(userMentionRegex, `@${displayName}`);
    }
  }

  // Ganti mention role (<@&id>) menjadi @NamaRole
  if (message.mentions?.roles) {
    for (const [roleId, role] of message.mentions.roles) {
      if (!role?.name) continue;
      const roleMentionRegex = new RegExp(`<@&${roleId}>`, 'g');
      content = content.replace(roleMentionRegex, `@${role.name}`);
    }
  }

  // Ganti mention channel (<#id>) menjadi #nama-channel
  if (message.mentions?.channels) {
    for (const [channelId, ch] of message.mentions.channels) {
      if (!ch?.name) continue;
      const channelMentionRegex = new RegExp(`<#${channelId}>`, 'g');
      content = content.replace(channelMentionRegex, `#${ch.name}`);
    }
  }

  return content.trim();
}

/**
 * Mengambil daftar user lain yang di-mention di pesan (selain bot sendiri)
 * lengkap dengan user_id agar tool calling bisa menargetkan user secara akurat.
 */
export function extractMentionedUsers(message, botId) {
  if (!message.mentions?.users) return [];

  const result = [];
  for (const [userId, user] of message.mentions.users) {
    if (userId === botId) continue;
    const name =
      message.guild?.members?.cache?.get(userId)?.displayName ||
      user.globalName ||
      user.username;
    result.push({ id: userId, name });
  }
  return result;
}

/**
 * Mengambil daftar role yang di-mention di pesan lengkap dengan role_id.
 */
export function extractMentionedRoles(message) {
  if (!message.mentions?.roles) return [];

  const result = [];
  for (const [roleId, role] of message.mentions.roles) {
    if (!role?.name) continue;
    result.push({ id: roleId, name: role.name });
  }
  return result;
}

/**
 * Mengambil daftar channel yang di-mention di pesan lengkap dengan channel_id.
 */
export function extractMentionedChannels(message) {
  if (!message.mentions?.channels) return [];

  const result = [];
  for (const [channelId, ch] of message.mentions.channels) {
    if (!ch?.name) continue;
    result.push({ id: channelId, name: ch.name });
  }
  return result;
}

/**
 * Mengecek apakah pesan berasal dari channel yang diizinkan.
 * Mendukung Set/Array ID (kompatibilitas lama) maupun objek settings.chat
 * dengan mode 'all' | 'whitelist' | 'blacklist'.
 */
export function isChannelAllowed(channelId, allowedChannelIds) {
  const id = String(channelId || '');
  if (!allowedChannelIds) {
    return true;
  }

  if (allowedChannelIds instanceof Set) {
    if (allowedChannelIds.size === 0) return true;
    return allowedChannelIds.has(id);
  }

  if (Array.isArray(allowedChannelIds)) {
    if (allowedChannelIds.length === 0) return true;
    return allowedChannelIds.includes(id);
  }

  if (typeof allowedChannelIds === 'object') {
    const mode = String(allowedChannelIds.allowedChannelMode || 'all').trim().toLowerCase();
    const allowedSet = new Set(
      Array.isArray(allowedChannelIds.allowedChannelIds)
        ? allowedChannelIds.allowedChannelIds.map(String)
        : []
    );
    const ignoredSet = new Set(
      Array.isArray(allowedChannelIds.ignoredChannelIds)
        ? allowedChannelIds.ignoredChannelIds.map(String)
        : []
    );

    if (mode === 'all') {
      return true;
    }
    if (mode === 'blacklist') {
      return !ignoredSet.has(id);
    }
    if (mode === 'whitelist') {
      return !ignoredSet.has(id) && allowedSet.has(id);
    }
    return true;
  }

  return true;
}

/**
 * Mengecek apakah pengirim pesan (termasuk akun bot Discord) diizinkan mendapat respons.
 * Kebijakan fail-closed: jika pengirim adalah bot, hanya bot dalam whitelist user_id yang diizinkan,
 * sementara webhook dan diri sendiri selalu ditolak.
 */
export function isBotSenderAllowed({
  authorId,
  isBot = false,
  isWebhook = false,
  selfBotId = null,
  allowedBotIds = [],
} = {}) {
  if (!isBot) return true;
  if (isWebhook) return false;

  const cleanAuthorId = String(authorId || '').trim();
  if (!cleanAuthorId) return false;
  if (selfBotId && cleanAuthorId === String(selfBotId).trim()) {
    return false;
  }

  let rawList = [];
  if (allowedBotIds instanceof Set) {
    rawList = [...allowedBotIds];
  } else if (Array.isArray(allowedBotIds)) {
    rawList = allowedBotIds;
  } else if (allowedBotIds && Array.isArray(allowedBotIds.allowedBotUserIds)) {
    rawList = allowedBotIds.allowedBotUserIds;
  }

  const allowedSet = new Set(
    rawList.map((id) => String(id || '').trim()).filter((id) => /^\d{17,20}$/.test(id))
  );
  return allowedSet.has(cleanAuthorId);
}

/**
 * Rem anti-loop percakapan antar-bot per channel.
 * Menghitung jumlah balasan beruntun ke bot whitelist sebelum ada pesan member manusia yang menyela.
 */
export function createBotLoopGuard({ windowMs = 5 * 60 * 1000 } = {}) {
  const streaksByChannel = new Map();

  function recordHumanMessage(channelId) {
    if (!channelId) return;
    streaksByChannel.delete(String(channelId));
  }

  function canReplyToBot(channelId, botUserId, maxConsecutive = 3, now = Date.now()) {
    const key = String(channelId || '');
    const limit = Math.max(1, Math.min(10, Number.parseInt(maxConsecutive, 10) || 3));
    if (!key) return { allowed: true, count: 0, max: limit };

    const entry = streaksByChannel.get(key);
    if (!entry) {
      return { allowed: true, count: 0, max: limit };
    }
    if (now - entry.lastReplyAt > windowMs) {
      streaksByChannel.delete(key);
      return { allowed: true, count: 0, max: limit };
    }

    if (entry.consecutiveCount >= limit) {
      return {
        allowed: false,
        count: entry.consecutiveCount,
        max: limit,
        lastBotId: entry.lastBotId,
      };
    }

    return { allowed: true, count: entry.consecutiveCount, max: limit };
  }

  function recordBotReply(channelId, botUserId, now = Date.now()) {
    const key = String(channelId || '');
    if (!key) return;
    const prev = streaksByChannel.get(key);
    const activePrev = prev && now - prev.lastReplyAt <= windowMs ? prev.consecutiveCount : 0;
    streaksByChannel.set(key, {
      consecutiveCount: activePrev + 1,
      lastBotId: String(botUserId || ''),
      lastReplyAt: now,
    });
  }

  function clear(channelId) {
    if (channelId) {
      streaksByChannel.delete(String(channelId));
    } else {
      streaksByChannel.clear();
    }
  }

  return {
    recordHumanMessage,
    canReplyToBot,
    recordBotReply,
    clear,
  };
}

/**
 * Mendeteksi apakah pesan merupakan reply langsung ke pesan milik bot ini,
 * termasuk saat pengirim (misal bot lain) menonaktifkan ping repliedUser.
 */
export function isDirectReplyToBot(message, botId, prefetchedReference = null) {
  const cleanBotId = String(botId || '').trim();
  if (!cleanBotId || !message) return false;

  const repliedUserId = message.mentions?.repliedUser?.id;
  if (repliedUserId && String(repliedUserId) === cleanBotId) {
    return true;
  }

  const refAuthorId = prefetchedReference?.author?.id;
  if (refAuthorId && String(refAuthorId) === cleanBotId) {
    return true;
  }

  return false;
}

/**
 * Mengekstrak teks yang dapat dibaca dari Discord Embed jika pesan bot hanya berisi embed.
 */
export function extractEmbedText(message, maxLength = 2000) {
  const embeds = Array.isArray(message?.embeds) ? message.embeds : [];
  if (embeds.length === 0) return '';
  const parts = [];
  for (const embed of embeds.slice(0, 3)) {
    const chunk = [];
    if (embed?.title) chunk.push(String(embed.title).trim());
    if (embed?.description) chunk.push(String(embed.description).trim());
    if (Array.isArray(embed?.fields)) {
      for (const field of embed.fields.slice(0, 10)) {
        const name = String(field?.name || '').trim();
        const val = String(field?.value || '').trim();
        if (name || val) {
          chunk.push(name && val ? `${name}: ${val}` : name || val);
        }
      }
    }
    if (embed?.footer?.text) {
      chunk.push(String(embed.footer.text).trim());
    }
    const text = chunk.filter(Boolean).join('\n');
    if (text) parts.push(text);
  }
  return parts.join('\n\n').slice(0, maxLength).trim();
}

/**
 * Memecah pesan panjang agar tidak melewati batas 2.000 karakter Discord.
 * Menjaga pemisahan di batas paragraf/baris/spasi dan menutup code block jika terpotong.
 */
export function splitMessage(text, maxLength = 1950) {
  const input = String(text || '').trim();
  if (!input) return ['Maaf, pikiranku sempat kosong sebentar. Coba ulangi pesanmu.'];
  if (input.length <= maxLength) return [input];

  const chunks = [];
  let remaining = input;
  let openFence = null; // Menyimpan pembuka code block seperti ```js jika terpotong

  while (remaining.length > 0) {
    const prefix = openFence ? `${openFence}\n` : '';
    const available = maxLength - prefix.length - 10; // Cadangan untuk penutup ```

    if (prefix.length + remaining.length <= maxLength) {
      chunks.push(prefix + remaining);
      break;
    }

    const slice = remaining.slice(0, available);
    let splitIndex = slice.lastIndexOf('\n\n');
    if (splitIndex < available * 0.4) {
      splitIndex = slice.lastIndexOf('\n');
    }
    if (splitIndex < available * 0.4) {
      splitIndex = slice.lastIndexOf(' ');
    }
    if (splitIndex <= 0) {
      splitIndex = available;
    }

    const chunkBody = remaining.slice(0, splitIndex).trimEnd();
    remaining = remaining.slice(splitIndex).trimStart();

    let chunk = prefix + chunkBody;

    // Cek apakah jumlah ``` ganjil di dalam chunk (artinya ada code block yang belum ditutup)
    const fenceMatches = chunk.match(/```[^\n]*/g) || [];
    if (fenceMatches.length % 2 === 1) {
      openFence = fenceMatches[fenceMatches.length - 1];
      chunk += '\n```';
    } else {
      openFence = null;
    }

    chunks.push(chunk);
  }

  return chunks;
}

/**
 * Memformat waktu sistem server saat ini dalam Bahasa Indonesia beserta nama zona waktunya.
 */
export function formatSystemTime(
  date = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jakarta'
) {
  const formatted = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
    timeZone,
    hour12: false,
  }).format(date);

  return `${formatted} (${timeZone})`;
}
