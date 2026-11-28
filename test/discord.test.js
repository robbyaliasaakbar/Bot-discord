import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ChannelType, Collection, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { createPromptLoader } from '../src/utils/prompt.js';
import {
  createMemoryStore,
  normalizeMemberRole,
  parseMemoryMarkdown,
  renderMemoryMarkdown,
} from '../src/utils/memory.js';
import {
  createBotLoopGuard,
  extractEmbedText,
  extractMentionedChannels,
  extractMentionedRoles,
  extractMentionedUsers,
  extractPrompt,
  formatSystemTime,
  isBotSenderAllowed,
  isChannelAllowed,
  isDirectReplyToBot,
  splitMessage,
} from '../src/utils/discord.js';
import {
  discordTools,
  executeDiscordTool,
  getCallerAuthority,
  getToolsForUser,
  isBotAdmin,
  isDiscordAdministrator,
  normalizeRoleColor,
  parseChannelId,
  parseRoleId,
  parseSnowflakeId,
  validateModerationTarget,
  validateSuperAdminProtection,
} from '../src/tools/discordTools.js';
import {
  buildConfirmationRow,
  clearAllPendingConfirmations,
  consumePendingConfirmation,
  createPendingConfirmation,
  parseConfirmationCustomId,
} from '../src/tools/confirmations.js';
import {
  buildMusicControlRow,
  formatDuration,
  parseMusicControlCustomId,
  stopAllMusic,
  validateMusicInput,
} from '../src/music/player.js';
import {
  buildDocxBufferFromText,
  downloadAndProcessAttachments,
  extractTextFromBuffer,
  sanitizeOutputFilename,
} from '../src/utils/attachments.js';
import {
  acquireImageSlot,
  buildImageCooldownMessage,
  clearAllImageCooldowns,
  completeImageSlot,
} from '../src/tools/imageCooldown.js';
import { editImageWithProvider, generateImageWithProvider } from '../src/ai/images.js';

test('extractPrompt menghapus mention bot dan merapikan mention user, role, dan channel', () => {
  const fakeMessage = {
    content: '<@!111> pindahin <@222> ke <@&333> terus cek <#444> <@111>',
    mentions: {
      users: new Map([
        ['111', { username: 'Aisyah', globalName: 'Aisyah' }],
        ['222', { username: 'ohjin', globalName: 'ohJIN' }],
      ]),
      roles: new Map([['333', { name: 'Sepuh Coding' }]]),
      channels: new Map([['444', { name: 'lobby-dev' }]]),
    },
    guild: {
      members: {
        cache: new Map(),
      },
    },
  };

  assert.equal(
    extractPrompt(fakeMessage, '111'),
    'pindahin @ohJIN ke @Sepuh Coding terus cek #lobby-dev'
  );
  assert.deepEqual(extractMentionedUsers(fakeMessage, '111'), [
    { id: '222', name: 'ohJIN' },
  ]);
  assert.deepEqual(extractMentionedRoles(fakeMessage), [
    { id: '333', name: 'Sepuh Coding' },
  ]);
  assert.deepEqual(extractMentionedChannels(fakeMessage), [
    { id: '444', name: 'lobby-dev' },
  ]);
});

test('isChannelAllowed mengizinkan semua saat kosong dan memfilter saat diisi', () => {
  assert.equal(isChannelAllowed('123', new Set()), true);
  assert.equal(isChannelAllowed('123', new Set(['123', '456'])), true);
  assert.equal(isChannelAllowed('999', new Set(['123', '456'])), false);
});

test('splitMessage menjaga panjang di bawah batas Discord dan menutup code block', () => {
  const longCode = '```js\n' + 'console.log("hello world");\n'.repeat(120) + '```';
  const chunks = splitMessage(longCode, 1950);

  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 2000, `Chunk terlalu panjang: ${chunk.length}`);
    const fenceCount = (chunk.match(/```/g) || []).length;
    assert.equal(fenceCount % 2, 0, 'Code block harus tertutup rapi di setiap chunk');
  }
});

test('isBotAdmin bersifat fail-closed saat daftar kosong dan hanya mengizinkan ID terdaftar', () => {
  assert.equal(isBotAdmin('123456789012345678', new Set()), false);
  assert.equal(isBotAdmin('123456789012345678', new Set(['999999999999999999'])), false);
  assert.equal(isBotAdmin('123456789012345678', new Set(['123456789012345678'])), true);
});

test('parser ID dan warna role mengenali format Discord yang benar', () => {
  assert.equal(parseSnowflakeId('<@123456789012345678>'), '123456789012345678');
  assert.equal(parseSnowflakeId('<@!123456789012345678>'), '123456789012345678');
  assert.equal(parseSnowflakeId('123456789012345678'), '123456789012345678');
  assert.equal(parseSnowflakeId('budi'), null);

  assert.equal(parseRoleId('<@&123456789012345678>'), '123456789012345678');
  assert.equal(parseRoleId('123456789012345678'), '123456789012345678');
  assert.equal(parseRoleId('<@123456789012345678>'), null);

  assert.equal(parseChannelId('<#123456789012345678>'), '123456789012345678');
  assert.equal(parseChannelId('123456789012345678'), '123456789012345678');
  assert.equal(parseChannelId('#umum'), null);

  assert.deepEqual(normalizeRoleColor('3498db'), { hex: '#3498DB' });
  assert.deepEqual(normalizeRoleColor('#ff00aa'), { hex: '#FF00AA' });
  assert.ok(normalizeRoleColor('bukan-hex').error);
});

test('validateModerationTarget menolak target bot sendiri, pengirim sendiri, dan owner server', () => {
  assert.ok(
    validateModerationTarget({
      targetId: 'bot1',
      invokerId: 'admin1',
      botUserId: 'bot1',
      guildOwnerId: 'owner1',
    })
  );
  assert.ok(
    validateModerationTarget({
      targetId: 'admin1',
      invokerId: 'admin1',
      botUserId: 'bot1',
      guildOwnerId: 'owner1',
    })
  );
  assert.ok(
    validateModerationTarget({
      targetId: 'owner1',
      invokerId: 'admin1',
      botUserId: 'bot1',
      guildOwnerId: 'owner1',
    })
  );
  assert.equal(
    validateModerationTarget({
      targetId: 'member1',
      invokerId: 'admin1',
      botUserId: 'bot1',
      guildOwnerId: 'owner1',
    }),
    null
  );
});

test('getToolsForUser membatasi non-admin hanya pada tool publik (voice, musik, file, gambar) dan menolak tool admin', async () => {
  assert.equal(discordTools.length, 37);
  assert.equal(getToolsForUser(true).length, 37);
  assert.deepEqual(
    getToolsForUser(false).map((t) => t.function.name),
    [
      'join_voice_channel',
      'leave_voice_channel',
      'play_music',
      'pause_music',
      'resume_music',
      'skip_music',
      'stop_music',
      'get_music_queue',
      'set_music_volume',
      'set_music_loop',
      'send_file',
      'generate_image',
      'edit_image',
    ]
  );

  for (const [toolName, args] of [
    ['get_server_info', {}],
    ['get_member_info', { target: '123456789012345678' }],
    ['kick_member', { target: '123456789012345678', reason: 'test' }],
    ['update_member_roles', { target: '123456789012345678', add_roles: ['Sepuh Coding'] }],
    ['move_member_voice', { target: '123456789012345678', channel: 'Voice 1' }],
    ['create_channel', { name: 'testing', type: 'text' }],
    ['delete_channel', { target: 'testing' }],
    ['delete_role', { target: 'Member' }],
    ['purge_messages', { count: 5 }],
    ['set_nickname', { target: '123456789012345678', nickname: 'Baru' }],
    ['save_member_profile', { target_user: '123456789012345678', calling_user: 'Budi' }],
    ['delete_member_profile', { target_user: '123456789012345678' }],
    ['save_memory', { content: 'fakta rahasia' }],
    ['list_memories', {}],
    ['delete_memory', { query: 'fakta' }],
    ['clear_memories', {}],
  ]) {
    const res = await executeDiscordTool(toolName, args, {
      invokerId: '999999999999999999',
      botAdminUserIds: new Set(['111111111111111111']),
      guild: {},
    });

    assert.equal(res.ok, false);
    assert.match(res.error, /Akses ditolak/);
  }
});

test('update_member_roles menambah dan melepas role sesuai hierarki bot', async () => {
  const everyoneRole = { id: 'guild1', name: '@everyone', position: 0, managed: false, editable: false };
  const oldRole = { id: 'role_old', name: 'Newbie', position: 1, managed: false, editable: true };
  const newRole = { id: 'role_new', name: 'Sepuh Coding', position: 2, managed: false, editable: true };
  const adminRole = { id: 'role_top', name: 'Owner Role', position: 10, managed: false, editable: false };

  const guildRoles = new Collection([
    [everyoneRole.id, everyoneRole],
    [oldRole.id, oldRole],
    [newRole.id, newRole],
    [adminRole.id, adminRole],
  ]);

  const memberRolesCache = new Collection([
    [everyoneRole.id, everyoneRole],
    [oldRole.id, oldRole],
  ]);

  const targetMember = {
    id: '222222222222222222',
    displayName: 'ohJIN',
    user: { username: 'ohjin', globalName: 'ohJIN', bot: false },
    roles: {
      cache: memberRolesCache,
      add: async (rolesToAdd) => {
        for (const r of rolesToAdd) memberRolesCache.set(r.id, r);
      },
      remove: async (rolesToRemove) => {
        for (const r of rolesToRemove) memberRolesCache.delete(r.id);
      },
    },
  };

  const botMember = {
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    roles: { highest: { name: 'Aisyah', position: 5 } },
  };

  const fakeGuild = {
    id: 'guild1',
    ownerId: 'owner1',
    roles: { fetch: async () => guildRoles },
    members: {
      me: botMember,
      fetch: async (id) => {
        if (id === targetMember.id) return targetMember;
        throw new Error('not found');
      },
    },
  };

  const okRes = await executeDiscordTool(
    'update_member_roles',
    {
      target: targetMember.id,
      add_roles: ['Sepuh Coding'],
      remove_roles: ['Newbie'],
    },
    {
      guild: fakeGuild,
      invokerId: '111111111111111111',
      botUserId: 'bot1',
      botAdminUserIds: new Set(['111111111111111111']),
    }
  );

  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.added, [{ id: 'role_new', name: 'Sepuh Coding' }]);
  assert.deepEqual(okRes.removed, [{ id: 'role_old', name: 'Newbie' }]);
  assert.equal(memberRolesCache.has('role_new'), true);
  assert.equal(memberRolesCache.has('role_old'), false);

  const blockedRes = await executeDiscordTool(
    'update_member_roles',
    { target: targetMember.id, add_roles: ['Owner Role'] },
    {
      guild: fakeGuild,
      invokerId: '111111111111111111',
      botUserId: 'bot1',
      botAdminUserIds: new Set(['111111111111111111']),
    }
  );

  assert.equal(blockedRes.ok, false);
  assert.match(blockedRes.error, /posisi rolenya/i);
});

test('move_member_voice memindahkan member yang ada di voice channel', async () => {
  let movedTo = null;
  const voiceFrom = { id: '300000000000000001', name: 'Lobby', type: ChannelType.GuildVoice };
  const voiceTo = { id: '300000000000000002', name: 'Sepuh Coding', type: ChannelType.GuildVoice };

  const targetMember = {
    id: '222222222222222222',
    displayName: 'ohJIN',
    voice: {
      channelId: voiceFrom.id,
      channel: voiceFrom,
      fetch: async () => targetMember.voice,
      setChannel: async (ch) => {
        movedTo = ch;
      },
    },
  };

  const fakeGuild = {
    id: 'guild1',
    channels: {
      fetch: async () =>
        new Collection([
          [voiceFrom.id, voiceFrom],
          [voiceTo.id, voiceTo],
        ]),
    },
    members: {
      me: {
        permissions: new PermissionsBitField([PermissionFlagsBits.MoveMembers]),
        roles: { highest: { name: 'Aisyah', position: 5 } },
      },
      fetch: async () => targetMember,
    },
  };

  const res = await executeDiscordTool(
    'move_member_voice',
    { target: targetMember.id, channel: 'Sepuh Coding' },
    {
      guild: fakeGuild,
      invokerId: '111111111111111111',
      botUserId: 'bot1',
      botAdminUserIds: new Set(['111111111111111111']),
    }
  );

  assert.equal(res.ok, true);
  assert.equal(movedTo.id, voiceTo.id);
  assert.deepEqual(res.to_channel, { id: voiceTo.id, name: 'Sepuh Coding' });
});

test('confirmations.js menjaga single-use, hak akses pembuat, dan expiry', () => {
  clearAllPendingConfirmations();

  const entry = createPendingConfirmation({
    toolName: 'purge_messages',
    args: { count: 20 },
    summary: 'Hapus 20 pesan terakhir',
    invokerId: '111111111111111111',
    guildId: 'guild1',
    channelId: 'chan1',
    triggerMessageId: 'msg1',
    ttlMs: 10_000,
  });

  const row = buildConfirmationRow(entry.id);
  assert.equal(row.components.length, 2);
  assert.deepEqual(parseConfirmationCustomId(`confirm_yes:${entry.id}`), {
    decision: 'yes',
    id: entry.id,
  });
  assert.deepEqual(parseConfirmationCustomId(`confirm_no:${entry.id}`), {
    decision: 'no',
    id: entry.id,
  });

  // User lain ditolak tanpa menghapus entry
  assert.deepEqual(consumePendingConfirmation(entry.id, '999999999999999999'), {
    status: 'unauthorized',
  });

  // Pemilik asli berhasil mengkonsumsi sekali
  const okConsume = consumePendingConfirmation(entry.id, '111111111111111111');
  assert.equal(okConsume.status, 'ok');
  assert.equal(okConsume.entry.id, entry.id);

  // Klik kedua ditolak (single-use)
  assert.deepEqual(consumePendingConfirmation(entry.id, '111111111111111111'), {
    status: 'not_found',
  });

  // Expiry check
  const expiredEntry = createPendingConfirmation({
    toolName: 'kick_member',
    args: { target: '222' },
    summary: 'Kick user',
    invokerId: '111111111111111111',
    guildId: 'guild1',
    channelId: 'chan1',
    triggerMessageId: 'msg2',
    ttlMs: 1000,
  });
  const expiredResult = consumePendingConfirmation(
    expiredEntry.id,
    '111111111111111111',
    Date.now() + 5000
  );
  assert.equal(expiredResult.status, 'expired');

  clearAllPendingConfirmations();
});

test('purge_messages wajib konfirmasi Yes/No dulu dan mengecualikan pesan trigger serta pesan konfirmasi', async () => {
  clearAllPendingConfirmations();

  let deletedIds = null;
  const messagesCollection = new Collection([
    ['msg_confirm', { id: 'msg_confirm', author: { id: 'bot1' } }],
    ['msg_trigger', { id: 'msg_trigger', author: { id: '111111111111111111' } }],
    ['msg_3', { id: 'msg_3', author: { id: '222222222222222222' } }],
    ['msg_2', { id: 'msg_2', author: { id: '222222222222222222' } }],
    ['msg_1', { id: 'msg_1', author: { id: '222222222222222222' } }],
  ]);

  const fakeBotMember = {
    permissions: new PermissionsBitField([PermissionFlagsBits.ManageMessages]),
    roles: { highest: { name: 'Aisyah', position: 5 } },
  };

  const fakeChannel = {
    id: 'chan1',
    permissionsFor: () => new PermissionsBitField([PermissionFlagsBits.ManageMessages]),
    messages: { fetch: async () => messagesCollection },
    bulkDelete: async (candidates) => {
      deletedIds = candidates.map((m) => m.id);
      return new Collection(candidates.map((m) => [m.id, m]));
    },
  };

  const fakeGuild = {
    id: 'guild1',
    members: { me: fakeBotMember },
  };

  const pendingConfirmations = [];
  const firstCall = await executeDiscordTool(
    'purge_messages',
    { count: 2 },
    {
      guild: fakeGuild,
      channel: fakeChannel,
      invokerId: '111111111111111111',
      botUserId: 'bot1',
      triggerMessageId: 'msg_trigger',
      botAdminUserIds: new Set(['111111111111111111']),
      confirmed: false,
      pendingConfirmations,
    }
  );

  // Belum mengeksekusi bulkDelete!
  assert.equal(firstCall.ok, true);
  assert.equal(firstCall.pending_confirmation, true);
  assert.equal(deletedIds, null);
  assert.equal(pendingConfirmations.length, 1);

  // Setelah konfirmasi Yes (confirmed: true), barulah dieksekusi & tidak menghapus trigger/konfirmasi
  const confirmedCall = await executeDiscordTool(
    'purge_messages',
    { count: 2 },
    {
      guild: fakeGuild,
      channel: fakeChannel,
      invokerId: '111111111111111111',
      botUserId: 'bot1',
      triggerMessageId: 'msg_trigger',
      confirmationMessageId: 'msg_confirm',
      botAdminUserIds: new Set(['111111111111111111']),
      confirmed: true,
    }
  );

  assert.equal(confirmedCall.ok, true);
  assert.equal(confirmedCall.deleted_count, 2);
  assert.deepEqual(deletedIds, ['msg_3', 'msg_2']);

  clearAllPendingConfirmations();
});

test('join_voice_channel ("sini") dan leave_voice_channel mengelola koneksi voice bot', async () => {
  let activeConn = null;
  let destroyed = false;

  const voiceChannel = {
    id: '400000000000000001',
    name: 'Nongkrong',
    type: ChannelType.GuildVoice,
    userLimit: 0,
    members: new Collection(),
    permissionsFor: () =>
      new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]),
  };

  const fakeBotMember = {
    id: 'bot1',
    permissions: new PermissionsBitField([PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel]),
    roles: { highest: { name: 'Aisyah', position: 5 } },
    voice: {
      get channelId() {
        return activeConn ? voiceChannel.id : null;
      },
      get channel() {
        return activeConn ? voiceChannel : null;
      },
      fetch: async () => fakeBotMember.voice,
      disconnect: async () => {
        activeConn = null;
      },
    },
  };

  const fakeInvokerMember = {
    id: '111111111111111111',
    voice: {
      channelId: voiceChannel.id,
      channel: voiceChannel,
      fetch: async () => fakeInvokerMember.voice,
    },
  };

  const fakeGuild = {
    id: 'guild1',
    voiceAdapterCreator: () => ({}),
    channels: {
      fetch: async (id) => (id ? voiceChannel : new Collection([[voiceChannel.id, voiceChannel]])),
    },
    members: {
      me: fakeBotMember,
      fetch: async (id) => (id === fakeInvokerMember.id ? fakeInvokerMember : fakeBotMember),
    },
  };

  const fakeVoiceApi = {
    VoiceConnectionStatus: {
      Ready: 'ready',
      Disconnected: 'disconnected',
      Signalling: 'signalling',
      Connecting: 'connecting',
      Destroyed: 'destroyed',
    },
    getVoiceConnection: () => activeConn,
    joinVoiceChannel: ({ channelId }) => {
      activeConn = {
        joinConfig: { channelId },
        state: { status: 'ready' },
        on: () => {},
        destroy: () => {
          destroyed = true;
          activeConn.state.status = 'destroyed';
          activeConn = null;
        },
      };
      return activeConn;
    },
    entersState: async (conn) => conn,
  };

  const joinRes = await executeDiscordTool(
    'join_voice_channel',
    { channel: 'sini' },
    {
      guild: fakeGuild,
      invokerId: fakeInvokerMember.id,
      botUserId: 'bot1',
      botAdminUserIds: new Set([fakeInvokerMember.id]),
      voiceApi: fakeVoiceApi,
    }
  );

  assert.equal(joinRes.ok, true);
  assert.deepEqual(joinRes.channel, {
    id: voiceChannel.id,
    name: 'Nongkrong',
    type: 'voice',
  });
  assert.ok(activeConn);

  const leaveRes = await executeDiscordTool(
    'leave_voice_channel',
    {},
    {
      guild: fakeGuild,
      invokerId: fakeInvokerMember.id,
      botUserId: 'bot1',
      botAdminUserIds: new Set([fakeInvokerMember.id]),
      voiceApi: fakeVoiceApi,
    }
  );

  assert.equal(leaveRes.ok, true);
  assert.equal(destroyed, true);
  assert.deepEqual(leaveRes.left_channel, { id: voiceChannel.id, name: 'Nongkrong' });
});

test('createPromptLoader membaca file prompt, auto-reload saat berubah, dan fallback saat kosong/tidak ada', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-prompt-test-'));
  const promptPath = path.join(tempDir, 'prompt.md');

  try {
    const loader = createPromptLoader({
      filePath: promptPath,
      fallbackPrompt: 'Fallback prompt default',
    });

    // 1. File belum ada -> pakai fallback
    const missing = await loader.load();
    assert.equal(missing.source, 'fallback');
    assert.equal(missing.text, 'Fallback prompt default');

    // 2. File dibuat -> pakai isi file
    await fs.writeFile(promptPath, 'Halo aku Aisyah versi 1', 'utf8');
    const first = await loader.load();
    assert.equal(first.source, 'file');
    assert.equal(first.text, 'Halo aku Aisyah versi 1');

    // 3. File diubah -> auto-reload mendeteksi perubahan
    await fs.writeFile(promptPath, 'Halo aku Aisyah versi 2 yang lebih panjang', 'utf8');
    const updated = await loader.load();
    assert.equal(updated.source, 'file');
    assert.equal(updated.text, 'Halo aku Aisyah versi 2 yang lebih panjang');
    assert.equal(updated.changed, true);

    // 4. File dikosongkan -> kembali ke fallback
    await fs.writeFile(promptPath, '   \n  ', 'utf8');
    const emptied = await loader.load();
    assert.equal(emptied.source, 'fallback');
    assert.equal(emptied.text, 'Fallback prompt default');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('user biasa boleh suruh bot masuk/keluar voice publik, tapi ditolak di voice channel privat tanpa izin', async () => {
  let activeConn = null;
  const regularUserId = '999999999999999999';
  const adminUserId = '111111111111111111';

  const publicVoice = {
    id: '500000000000000001',
    name: 'Umum Voice',
    type: ChannelType.GuildVoice,
    userLimit: 0,
    members: new Collection(),
    permissionsFor: () =>
      new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect]),
  };

  const privateVoice = {
    id: '500000000000000002',
    name: 'Ruang Admin',
    type: ChannelType.GuildVoice,
    userLimit: 0,
    members: new Collection(),
    permissionsFor: (member) =>
      member.id === 'bot1'
        ? new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
        : new PermissionsBitField([]),
  };

  const regularMember = {
    id: regularUserId,
    voice: {
      channelId: publicVoice.id,
      channel: publicVoice,
      fetch: async () => regularMember.voice,
    },
  };

  const botMember = {
    id: 'bot1',
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    roles: { highest: { name: 'Aisyah', position: 5 } },
    voice: {
      get channelId() {
        return activeConn ? activeConn.joinConfig.channelId : null;
      },
      get channel() {
        if (!activeConn) return null;
        return activeConn.joinConfig.channelId === privateVoice.id ? privateVoice : publicVoice;
      },
      fetch: async () => botMember.voice,
      disconnect: async () => {
        activeConn = null;
      },
    },
  };

  const fakeGuild = {
    id: 'guild1',
    voiceAdapterCreator: () => ({}),
    channels: {
      fetch: async (id) => {
        const all = new Collection([
          [publicVoice.id, publicVoice],
          [privateVoice.id, privateVoice],
        ]);
        return id ? all.get(id) || null : all;
      },
    },
    members: {
      me: botMember,
      fetch: async (id) => (id === regularUserId ? regularMember : botMember),
    },
  };

  const fakeVoiceApi = {
    VoiceConnectionStatus: {
      Ready: 'ready',
      Disconnected: 'disconnected',
      Signalling: 'signalling',
      Connecting: 'connecting',
      Destroyed: 'destroyed',
    },
    getVoiceConnection: () => activeConn,
    joinVoiceChannel: ({ channelId }) => {
      activeConn = {
        joinConfig: { channelId },
        state: { status: 'ready' },
        on: () => {},
        destroy: () => {
          activeConn.state.status = 'destroyed';
          activeConn = null;
        },
      };
      return activeConn;
    },
    entersState: async (conn) => conn,
  };

  // 1. User biasa ditolak masuk ke voice privat yang tidak bisa ia akses
  const deniedPrivateJoin = await executeDiscordTool(
    'join_voice_channel',
    { channel: 'Ruang Admin' },
    {
      guild: fakeGuild,
      invokerId: regularUserId,
      botUserId: 'bot1',
      botAdminUserIds: new Set([adminUserId]),
      voiceApi: fakeVoiceApi,
    }
  );
  assert.equal(deniedPrivateJoin.ok, false);
  assert.equal(activeConn, null);

  // 2. User biasa boleh memanggil bot masuk ke voice publik tempat dia berada
  const publicJoin = await executeDiscordTool(
    'join_voice_channel',
    { channel: 'sini' },
    {
      guild: fakeGuild,
      invokerId: regularUserId,
      botUserId: 'bot1',
      botAdminUserIds: new Set([adminUserId]),
      voiceApi: fakeVoiceApi,
    }
  );
  assert.equal(publicJoin.ok, true);
  assert.equal(publicJoin.channel.name, 'Umum Voice');

  // 3. User biasa boleh menyuruh bot keluar dari voice publik
  const publicLeave = await executeDiscordTool(
    'leave_voice_channel',
    {},
    {
      guild: fakeGuild,
      invokerId: regularUserId,
      botUserId: 'bot1',
      botAdminUserIds: new Set([adminUserId]),
      voiceApi: fakeVoiceApi,
    }
  );
  assert.equal(publicLeave.ok, true);
  assert.equal(activeConn, null);

  // 4. Jika bot sedang di voice privat, user biasa tidak boleh menyuruh keluar
  activeConn = {
    joinConfig: { channelId: privateVoice.id },
    state: { status: 'ready' },
    on: () => {},
    destroy: () => {
      activeConn = null;
    },
  };
  const deniedPrivateLeave = await executeDiscordTool(
    'leave_voice_channel',
    {},
    {
      guild: fakeGuild,
      invokerId: regularUserId,
      botUserId: 'bot1',
      botAdminUserIds: new Set([adminUserId]),
      voiceApi: fakeVoiceApi,
    }
  );
  assert.equal(deniedPrivateLeave.ok, false);
  assert.match(deniedPrivateLeave.error, /privat/i);
  assert.ok(activeConn);
});

test('validateMusicInput, formatDuration, dan music control buttons aman terhadap SSRF dan input tidak valid', () => {
  assert.deepEqual(validateMusicInput('Payung Teduh Akad'), {
    ok: true,
    isUrl: false,
    value: 'Payung Teduh Akad',
  });
  assert.equal(validateMusicInput('https://www.youtube.com/watch?v=viW0M5R2BLo').ok, true);

  for (const blocked of [
    '',
    'file:///etc/passwd',
    'http://127.0.0.1:20128/v1',
    'http://localhost:3000/test.mp3',
    'http://169.254.169.254/latest/meta-data',
    'http://192.168.1.10/song.mp3',
    'http://[::1]/song.mp3',
    'https://user:pass@example.com/song.mp3',
  ]) {
    assert.equal(validateMusicInput(blocked).ok, false, `Harusnya ditolak: ${blocked}`);
  }

  assert.equal(formatDuration(256), '4:16');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatDuration(0, true), 'LIVE');

  const row = buildMusicControlRow('guild_music_test');
  assert.equal(row.components.length, 5);
  assert.equal(parseMusicControlCustomId('music_ctrl:toggle_pause'), 'toggle_pause');
  assert.equal(parseMusicControlCustomId('music_ctrl:skip'), 'skip');
  assert.equal(parseMusicControlCustomId('confirm_yes:123'), null);
});

test('alur musik lengkap (play, queue, pause, resume, volume, loop, skip, stop) dapat dipakai member di voice yang sama', async () => {
  stopAllMusic();

  let activeConn = null;
  let currentVolume = 1;
  let paused = false;
  let stopped = false;
  let cleanedCount = 0;

  const voiceChannel = {
    id: '600000000000000001',
    name: 'Musik Lounge',
    type: ChannelType.GuildVoice,
    userLimit: 0,
    members: new Collection(),
    permissionsFor: () =>
      new PermissionsBitField([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
      ]),
  };

  const memberInVoice = {
    id: '999999999999999999',
    displayName: 'MemberBiasa',
    user: { username: 'member' },
    voice: {
      channelId: voiceChannel.id,
      channel: voiceChannel,
      fetch: async () => memberInVoice.voice,
    },
  };

  const memberOutsideVoice = {
    id: '888888888888888888',
    displayName: 'OrangLuar',
    user: { username: 'luar' },
    voice: {
      channelId: null,
      channel: null,
      fetch: async () => memberOutsideVoice.voice,
    },
  };

  const botMember = {
    id: 'bot1',
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    roles: { highest: { name: 'Aisyah', position: 5 } },
    voice: {
      get channelId() {
        return activeConn ? activeConn.joinConfig.channelId : null;
      },
      get channel() {
        return activeConn ? voiceChannel : null;
      },
      fetch: async () => botMember.voice,
      disconnect: async () => {
        activeConn = null;
      },
    },
  };

  const fakeGuild = {
    id: 'guild_music_1',
    voiceAdapterCreator: () => ({}),
    channels: {
      fetch: async (id) => (id === voiceChannel.id ? voiceChannel : null),
    },
    members: {
      me: botMember,
      fetch: async (id) => {
        if (id === memberInVoice.id) return memberInVoice;
        if (id === memberOutsideVoice.id) return memberOutsideVoice;
        return botMember;
      },
    },
  };

  const fakePlayer = {
    state: { status: 'idle' },
    listeners: new Map(),
    on(event, fn) {
      this.listeners.set(event, fn);
    },
    play() {
      this.state.status = 'playing';
      paused = false;
      this.listeners.get('playing')?.();
    },
    pause() {
      this.state.status = 'paused';
      paused = true;
      this.listeners.get('paused')?.();
      return true;
    },
    unpause() {
      this.state.status = 'playing';
      paused = false;
      this.listeners.get('playing')?.();
      return true;
    },
    stop() {
      this.state.status = 'idle';
      stopped = true;
      this.listeners.get('idle')?.();
      return true;
    },
  };

  const fakeVoiceDeps = {
    AudioPlayerStatus: { Playing: 'playing', Paused: 'paused', Idle: 'idle' },
    NoSubscriberBehavior: { Pause: 'pause' },
    StreamType: { Raw: 'raw' },
    VoiceConnectionStatus: {
      Ready: 'ready',
      Disconnected: 'disconnected',
      Signalling: 'signalling',
      Connecting: 'connecting',
      Destroyed: 'destroyed',
    },
    createAudioPlayer: () => fakePlayer,
    getVoiceConnection: () => activeConn,
    joinVoiceChannel: ({ channelId }) => {
      activeConn = {
        joinConfig: { channelId },
        state: { status: 'ready' },
        on: () => {},
        subscribe: () => {},
        destroy: () => {
          activeConn = null;
        },
      };
      return activeConn;
    },
    entersState: async (conn) => conn,
  };

  const musicDeps = {
    voiceDeps: fakeVoiceDeps,
    trackResolver: async (validated, { requestedById, requestedByName }) => [
      {
        title: `Judul: ${validated.value}`,
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        durationSeconds: 180,
        durationText: '3:00',
        author: 'Artis Test',
        isLive: false,
        requestedById,
        requestedByName,
      },
    ],
    streamFactory: (_track, volume) => {
      currentVolume = volume / 100;
      return {
        resource: {
          volume: {
            setVolume: (v) => {
              currentVolume = v;
            },
          },
          playStream: { once: () => {} },
        },
        cleanup: () => {
          cleanedCount += 1;
        },
        getError: () => null,
      };
    },
  };

  let controlsShown = false;
  const commonCtx = {
    guild: fakeGuild,
    channel: { send: async () => {} },
    botUserId: 'bot1',
    botAdminUserIds: new Set(['111111111111111111']),
    musicDeps,
    onMusicControls: () => {
      controlsShown = true;
    },
  };

  // 1. Member biasa putar lagu ke-1 -> langsung play & tampilkan kontrol
  const play1 = await executeDiscordTool(
    'play_music',
    { query: 'Lagu Satu', volume: 80 },
    { ...commonCtx, invokerId: memberInVoice.id }
  );
  assert.equal(play1.ok, true);
  assert.equal(play1.started_immediately, true);
  assert.equal(controlsShown, true);
  assert.equal(currentVolume, 0.8);

  // 2. Member biasa request lagu ke-2 -> masuk antrean
  const play2 = await executeDiscordTool(
    'play_music',
    { query: 'Lagu Dua' },
    { ...commonCtx, invokerId: memberInVoice.id }
  );
  assert.equal(play2.ok, true);
  assert.equal(play2.started_immediately, false);
  assert.equal(play2.queue_position, 1);

  // 3. Orang di luar voice channel tidak bisa pause
  const outsiderPause = await executeDiscordTool(
    'pause_music',
    {},
    { ...commonCtx, invokerId: memberOutsideVoice.id }
  );
  assert.equal(outsiderPause.ok, false);
  assert.match(outsiderPause.error, /voice channel/i);

  // 4. Pause, resume, ubah volume, set loop, cek queue
  assert.equal(
    (await executeDiscordTool('pause_music', {}, { ...commonCtx, invokerId: memberInVoice.id })).ok,
    true
  );
  assert.equal(paused, true);

  assert.equal(
    (await executeDiscordTool('resume_music', {}, { ...commonCtx, invokerId: memberInVoice.id })).ok,
    true
  );
  assert.equal(paused, false);

  const volRes = await executeDiscordTool(
    'set_music_volume',
    { volume: 45 },
    { ...commonCtx, invokerId: memberInVoice.id }
  );
  assert.equal(volRes.ok, true);
  assert.equal(currentVolume, 0.45);

  const loopRes = await executeDiscordTool(
    'set_music_loop',
    { mode: 'queue' },
    { ...commonCtx, invokerId: memberInVoice.id }
  );
  assert.equal(loopRes.ok, true);
  assert.equal(loopRes.loop_mode, 'queue');

  const queueRes = await executeDiscordTool(
    'get_music_queue',
    {},
    { ...commonCtx, invokerId: memberInVoice.id }
  );
  assert.equal(queueRes.current.title, 'Judul: Lagu Satu');
  assert.equal(queueRes.queue.length, 1);

  // 5. Skip ke Lagu Dua
  const skipRes = await executeDiscordTool(
    'skip_music',
    {},
    { ...commonCtx, invokerId: memberInVoice.id }
  );
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.next_track.title, 'Judul: Lagu Dua');
  assert.ok(cleanedCount >= 1);

  // 6. Stop dan keluar voice
  const stopRes = await executeDiscordTool(
    'stop_music',
    { leave_voice: true },
    { ...commonCtx, invokerId: memberInVoice.id, voiceApi: fakeVoiceDeps }
  );
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.left_voice, true);
  assert.equal(stopped, true);
  assert.equal(activeConn, null);

  stopAllMusic();
});

test('attachments.js membaca file teks/kode/docx/biner, menolak URL non-Discord, dan mensanitasi nama file', async () => {
  const md = await extractTextFromBuffer(Buffer.from('# Catatan\nIsi dokumen', 'utf8'), {
    name: 'notes.md',
  });
  assert.equal(md.kind, 'text');
  assert.match(md.text, /Isi dokumen/);

  const customExt = await extractTextFromBuffer(Buffer.from('SELECT * FROM users;', 'utf8'), {
    name: 'query.sql',
  });
  assert.equal(customExt.kind, 'text');
  assert.match(customExt.text, /SELECT \* FROM users/);

  const docxBuf = await buildDocxBufferFromText('# Judul Laporan\nParagraf isi laporan.');
  const docxRead = await extractTextFromBuffer(docxBuf, { name: 'laporan.docx' });
  assert.equal(docxRead.kind, 'docx');
  assert.match(docxRead.text, /Judul Laporan/);
  assert.match(docxRead.text, /Paragraf isi laporan/);

  const binary = await extractTextFromBuffer(Buffer.from([0x00, 0x01, 0x02, 0xff]), {
    name: 'data.bin',
  });
  assert.equal(binary.kind, 'binary');

  assert.equal(sanitizeOutputFilename('../../etc/passwd'), 'passwd.txt');
  assert.equal(sanitizeOutputFilename('malware.exe'), 'malware.exe.txt');
  assert.equal(sanitizeOutputFilename('hasil-edit.md'), 'hasil-edit.md');

  const pngBytes = Buffer.from('fake-png-data');
  const processed = await downloadAndProcessAttachments(
    [
      {
        name: 'foto.png',
        url: 'https://cdn.discordapp.com/attachments/1/2/foto.png',
        contentType: 'image/png',
        size: pngBytes.length,
        sourceLabel: 'lampiran pesan ini',
      },
      {
        name: 'ssrf.txt',
        url: 'http://127.0.0.1:20128/secret.txt',
        contentType: 'text/plain',
        size: 10,
      },
    ],
    {
      fetchFn: async () => new Response(pngBytes, { status: 200 }),
    }
  );

  assert.equal(processed.images.length, 1);
  assert.equal(processed.images[0].dataUrl, `data:image/png;base64,${pngBytes.toString('base64')}`);
  assert.equal(processed.files.length, 0);
  assert.equal(processed.warnings.length, 1);
});

test('send_file menghasilkan lampiran teks dan .docx untuk semua member', async () => {
  const outputAttachments = [];
  const resText = await executeDiscordTool(
    'send_file',
    { filename: 'app.js', content: 'console.log("oke");' },
    {
      guild: { id: 'g1', members: { me: { roles: { highest: { name: 'Aisyah' } } } } },
      invokerId: '999999999999999999',
      botAdminUserIds: new Set(['111111111111111111']),
      outputAttachments,
    }
  );
  assert.equal(resText.ok, true);
  assert.equal(outputAttachments[0].name, 'app.js');
  assert.equal(outputAttachments[0].buffer.toString('utf8'), 'console.log("oke");');

  const resDocx = await executeDiscordTool(
    'send_file',
    { filename: 'revisi.docx', content: '# Revisi\nSudah diperbaiki.' },
    {
      guild: { id: 'g1', members: { me: { roles: { highest: { name: 'Aisyah' } } } } },
      invokerId: '999999999999999999',
      botAdminUserIds: new Set(['111111111111111111']),
      outputAttachments,
    }
  );
  assert.equal(resDocx.ok, true);
  assert.equal(resDocx.format, 'docx');
  const parsedDocx = await extractTextFromBuffer(outputAttachments[1].buffer, {
    name: 'revisi.docx',
  });
  assert.match(parsedDocx.text, /Sudah diperbaiki/);
});

test('generate_image dan edit_image menerapkan cooldown hardcoded 60 detik per user setelah sukses', async () => {
  clearAllImageCooldowns();

  const userA = '999999999999999999';
  const userB = '888888888888888888';
  const fakeGuild = { id: 'g1', members: { me: { roles: { highest: { name: 'Aisyah' } } } } };

  let hardcodedText = null;
  let hardcodedMeta = null;
  const outputA = [];

  // 1. Jika provider gagal, cooldown TIDAK terpakai
  const failedAttempt = await executeDiscordTool(
    'generate_image',
    { prompt: 'kucing' },
    {
      guild: fakeGuild,
      invokerId: userA,
      botAdminUserIds: new Set(['111111111111111111']),
      outputAttachments: outputA,
      imageConfig: { cooldownMs: 60_000 },
      imageDeps: {
        generateImage: async () => {
          throw new Error('Provider belum support');
        },
      },
    }
  );
  assert.equal(failedAttempt.ok, false);

  // 2. Generate pertama sukses -> langsung dapat gambar dan mulai cooldown 60 detik
  const firstGen = await executeDiscordTool(
    'generate_image',
    { prompt: 'kucing cyberpunk' },
    {
      guild: fakeGuild,
      invokerId: userA,
      botAdminUserIds: new Set(['111111111111111111']),
      outputAttachments: outputA,
      imageConfig: { cooldownMs: 60_000 },
      imageDeps: {
        generateImage: async () => ({ buffer: Buffer.from('img-1'), ext: 'png' }),
      },
    }
  );
  assert.equal(firstGen.ok, true);
  assert.equal(outputA.length, 1);
  assert.equal(firstGen.cooldown_seconds, 60);

  // 3. Permintaan kedua dari user yang sama sebelum 60 detik -> ditolak pakai respon hardcoded + stopwatch
  const blockedGen = await executeDiscordTool(
    'generate_image',
    { prompt: 'anjing cyberpunk' },
    {
      guild: fakeGuild,
      invokerId: userA,
      botAdminUserIds: new Set(['111111111111111111']),
      outputAttachments: outputA,
      imageConfig: { cooldownMs: 60_000 },
      onHardcodedReply: (text, meta) => {
        hardcodedText = text;
        hardcodedMeta = meta;
      },
      imageDeps: {
        generateImage: async () => ({ buffer: Buffer.from('img-2'), ext: 'png' }),
      },
    }
  );
  assert.equal(blockedGen.ok, false);
  assert.equal(blockedGen.cooldown_active, true);
  assert.ok(hardcodedText);
  assert.match(hardcodedText, /60 detik \(1 menit\)/);
  assert.match(hardcodedText, /Stopwatch Cooldown/i);
  assert.match(hardcodedText, /<t:\d+:R>/);
  assert.equal(hardcodedMeta.reason, 'cooldown');

  // 4. User lain (userB) tetap boleh edit gambar tanpa terpengaruh cooldown userA
  const outputB = [];
  const userBEdit = await executeDiscordTool(
    'edit_image',
    { prompt: 'ubah langit jadi malam' },
    {
      guild: fakeGuild,
      invokerId: userB,
      botAdminUserIds: new Set(['111111111111111111']),
      inputImages: [{ name: 'input.png', mimeType: 'image/png', buffer: Buffer.from('src') }],
      outputAttachments: outputB,
      imageConfig: { cooldownMs: 60_000 },
      imageDeps: {
        editImage: async () => ({ buffer: Buffer.from('edited-img'), ext: 'png' }),
      },
    }
  );
  assert.equal(userBEdit.ok, true);
  assert.equal(outputB.length, 1);

  // 5. Cek stopwatch expire via unit helpers
  clearAllImageCooldowns();
  const t0 = 1_700_000_000_000;
  assert.equal(acquireImageSlot(userA, t0).ok, true);
  completeImageSlot(userA, true, 60_000, t0);
  const mid = acquireImageSlot(userA, t0 + 15_000);
  assert.equal(mid.ok, false);
  assert.equal(mid.remainingSeconds, 45);
  assert.match(buildImageCooldownMessage({ remainingSeconds: 45, readyAtUnix: mid.readyAtUnix }), /45 detik/);
  assert.equal(acquireImageSlot(userA, t0 + 60_001).ok, true);

  clearAllImageCooldowns();
});

test('image provider mendukung images.generate dan fallback chat completions multimodal', async () => {
  const b64 = Buffer.from('hello-image').toString('base64');

  const directRes = await generateImageWithProvider({
    prompt: 'sunset',
    model: 'img-model',
    client: {
      images: {
        generate: async () => ({ data: [{ b64_json: b64 }] }),
      },
    },
  });
  assert.equal(directRes.buffer.toString('utf8'), 'hello-image');

  const fallbackRes = await editImageWithProvider({
    imageBuffer: Buffer.from('src-img'),
    prompt: 'make neon',
    model: 'omni-model',
    client: {
      images: {
        edit: async () => {
          const err = new Error('Not Found');
          err.status = 404;
          throw err;
        },
      },
      chat: {
        completions: {
          create: async () => ({
            choices: [
              {
                message: {
                  content: `Here is your image: ![result](data:image/png;base64,${b64})`,
                },
              },
            ],
          }),
        },
      },
    },
  });
  assert.equal(fallbackRes.buffer.toString('utf8'), 'hello-image');
});

test('kasta kekuasaan: Discord Administrator punya akses admin ke member biasa, kebal terhadap Super Admin tidak berlaku, dan Super Admin dapat menindak Administrator', async () => {
  clearAllPendingConfirmations();

  const superAdminId = '111111111111111111';
  const discordAdminId = '222222222222222222';
  const regularMemberId = '333333333333333333';
  const botAdminUserIds = new Set([superAdminId]);

  const actionsTaken = [];

  const superAdminMember = {
    id: superAdminId,
    displayName: 'MasRobby',
    user: { username: 'ohbor', bot: false },
    permissions: new PermissionsBitField([]),
    kickable: true,
    bannable: true,
    moderatable: true,
    manageable: true,
    roles: {
      cache: new Collection(),
      highest: { name: 'Member', position: 1 },
      add: async () => actionsTaken.push('super_role_add'),
      remove: async () => actionsTaken.push('super_role_remove'),
    },
    voice: {
      channelId: 'vc1',
      channel: { id: 'vc1', name: 'Lounge' },
      fetch: async () => superAdminMember.voice,
      setChannel: async () => actionsTaken.push('super_vc_move'),
      setMute: async () => actionsTaken.push('super_vc_mute'),
    },
    kick: async () => actionsTaken.push('super_kick'),
    ban: async () => actionsTaken.push('super_ban'),
    timeout: async () => actionsTaken.push('super_timeout'),
    setNickname: async () => actionsTaken.push('super_nick'),
  };

  const discordAdminMember = {
    id: discordAdminId,
    displayName: 'AdminServer',
    user: { username: 'admin1', bot: false },
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    kickable: true,
    bannable: true,
    moderatable: true,
    manageable: true,
    roles: {
      cache: new Collection(),
      highest: { name: 'Admin', position: 4 },
      add: async () => actionsTaken.push('admin_role_add'),
      remove: async () => actionsTaken.push('admin_role_remove'),
    },
    voice: {
      channelId: 'vc1',
      channel: { id: 'vc1', name: 'Lounge' },
      fetch: async () => discordAdminMember.voice,
      setChannel: async () => actionsTaken.push('admin_vc_move'),
      setMute: async () => actionsTaken.push('admin_vc_mute'),
    },
    kick: async () => actionsTaken.push('admin_kick'),
    ban: async () => actionsTaken.push('admin_ban'),
    timeout: async () => actionsTaken.push('admin_timeout'),
    setNickname: async () => actionsTaken.push('admin_nick'),
  };

  const regularMember = {
    id: regularMemberId,
    displayName: 'MemberBiasa',
    user: { username: 'member1', bot: false },
    permissions: new PermissionsBitField([]),
    kickable: true,
    bannable: true,
    moderatable: true,
    manageable: true,
    roles: { cache: new Collection(), highest: { name: 'Member', position: 1 } },
    voice: { channelId: null, fetch: async () => regularMember.voice },
    timeout: async () => actionsTaken.push('member_timeout'),
    setNickname: async () => actionsTaken.push('member_nick'),
  };

  const testRole = { id: 'role_vip', name: 'VIP', position: 2, managed: false, editable: true };
  const botMember = {
    id: 'bot1',
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    roles: { highest: { name: 'Aisyah', position: 10 } },
  };

  let purgedIds = [];
  const fakeChannel = {
    id: 'chan1',
    permissionsFor: () => new PermissionsBitField([PermissionFlagsBits.ManageMessages]),
    messages: {
      fetch: async () =>
        new Collection([
          ['m_super', { id: 'm_super', author: { id: superAdminId } }],
          ['m_reg', { id: 'm_reg', author: { id: regularMemberId } }],
        ]),
    },
    bulkDelete: async (candidates) => {
      purgedIds = candidates.map((m) => m.id);
      return new Collection(candidates.map((m) => [m.id, m]));
    },
  };

  const fakeGuild = {
    id: 'guild1',
    ownerId: '999999999999999999',
    roles: { fetch: async () => new Collection([[testRole.id, testRole]]) },
    members: {
      me: botMember,
      fetch: async (id) => {
        if (id === superAdminId) return superAdminMember;
        if (id === discordAdminId) return discordAdminMember;
        if (id === regularMemberId) return regularMember;
        throw new Error('not found');
      },
    },
  };

  // 1. Cek getCallerAuthority & isDiscordAdministrator
  assert.equal(isDiscordAdministrator(discordAdminMember, fakeGuild), true);
  assert.equal(isDiscordAdministrator(regularMember, fakeGuild), false);
  assert.equal(
    getCallerAuthority({ invokerId: superAdminId, invokerMember: superAdminMember, guild: fakeGuild, botAdminUserIds }).roleLabel,
    'super_admin'
  );
  assert.equal(
    getCallerAuthority({ invokerId: discordAdminId, invokerMember: discordAdminMember, guild: fakeGuild, botAdminUserIds }).roleLabel,
    'discord_admin'
  );
  assert.equal(
    getCallerAuthority({ invokerId: regularMemberId, invokerMember: regularMember, guild: fakeGuild, botAdminUserIds }).roleLabel,
    'member'
  );

  // 2. Discord Admin BISA menindak member biasa
  const adminTimeoutMember = await executeDiscordTool(
    'timeout_member',
    { target: regularMemberId, duration_minutes: 5, reason: 'spam' },
    { guild: fakeGuild, invokerId: discordAdminId, invokerMember: discordAdminMember, botUserId: 'bot1', botAdminUserIds }
  );
  assert.equal(adminTimeoutMember.ok, true);
  assert.ok(actionsTaken.includes('member_timeout'));

  // 3. Discord Admin TIDAK BISA melakukan apa pun ke Super Admin
  for (const [toolName, args] of [
    ['kick_member', { target: superAdminId }],
    ['ban_member', { target: superAdminId }],
    ['timeout_member', { target: superAdminId, duration_minutes: 5 }],
    ['update_member_roles', { target: superAdminId, add_roles: ['VIP'] }],
    ['set_nickname', { target: superAdminId, nickname: 'Iseng' }],
    ['move_member_voice', { target: superAdminId, channel: 'disconnect' }],
    ['voice_moderate_member', { target: superAdminId, server_mute: true }],
    ['purge_messages', { count: 5, target: superAdminId }],
  ]) {
    const blocked = await executeDiscordTool(toolName, args, {
      guild: fakeGuild,
      channel: fakeChannel,
      invokerId: discordAdminId,
      invokerMember: discordAdminMember,
      botUserId: 'bot1',
      botAdminUserIds,
      confirmed: true,
    });
    assert.equal(blocked.ok, false, `${toolName} ke Super Admin wajib ditolak`);
    assert.match(blocked.error, /Super Admin|kasta tertinggi/i);
  }

  // 4. Purge massal oleh Discord Admin otomatis melindungi pesan milik Super Admin
  const massPurge = await executeDiscordTool(
    'purge_messages',
    { count: 10 },
    {
      guild: fakeGuild,
      channel: fakeChannel,
      invokerId: discordAdminId,
      invokerMember: discordAdminMember,
      botUserId: 'bot1',
      botAdminUserIds,
      confirmed: true,
    }
  );
  assert.equal(massPurge.ok, true);
  assert.deepEqual(purgedIds, ['m_reg']);
  assert.equal(massPurge.skipped_protected_super_admin, 1);

  // 5. Super Admin BISA melakukan semua aksi ke Discord Administrator
  const superKickAdmin = await executeDiscordTool(
    'kick_member',
    { target: discordAdminId, reason: 'tes kasta' },
    { guild: fakeGuild, invokerId: superAdminId, invokerMember: superAdminMember, botUserId: 'bot1', botAdminUserIds, confirmed: true }
  );
  assert.equal(superKickAdmin.ok, true);

  const superTimeoutAdmin = await executeDiscordTool(
    'timeout_member',
    { target: discordAdminId, duration_minutes: 10 },
    { guild: fakeGuild, invokerId: superAdminId, invokerMember: superAdminMember, botUserId: 'bot1', botAdminUserIds }
  );
  assert.equal(superTimeoutAdmin.ok, true);

  const superNickAdmin = await executeDiscordTool(
    'set_nickname',
    { target: discordAdminId, nickname: 'Bawahan' },
    { guild: fakeGuild, invokerId: superAdminId, invokerMember: superAdminMember, botUserId: 'bot1', botAdminUserIds }
  );
  assert.equal(superNickAdmin.ok, true);

  const superRoleAdmin = await executeDiscordTool(
    'update_member_roles',
    { target: discordAdminId, add_roles: ['VIP'] },
    { guild: fakeGuild, invokerId: superAdminId, invokerMember: superAdminMember, botUserId: 'bot1', botAdminUserIds }
  );
  assert.equal(superRoleAdmin.ok, true);

  const superMuteAdmin = await executeDiscordTool(
    'voice_moderate_member',
    { target: discordAdminId, server_mute: true },
    { guild: fakeGuild, invokerId: superAdminId, invokerMember: superAdminMember, botUserId: 'bot1', botAdminUserIds }
  );
  assert.equal(superMuteAdmin.ok, true);

  assert.ok(actionsTaken.includes('admin_kick'));
  assert.ok(actionsTaken.includes('admin_timeout'));
  assert.ok(actionsTaken.includes('admin_nick'));
  assert.ok(actionsTaken.includes('admin_role_add'));
  assert.ok(actionsTaken.includes('admin_vc_mute'));
  assert.equal(actionsTaken.some((a) => a.startsWith('super_')), false);

  assert.ok(
    validateSuperAdminProtection({
      targetId: superAdminId,
      invokerIsSuperAdmin: false,
      botAdminUserIds,
    })
  );
  assert.equal(
    validateSuperAdminProtection({
      targetId: superAdminId,
      invokerIsSuperAdmin: true,
      botAdminUserIds,
    }),
    null
  );

  clearAllPendingConfirmations();
});

test('memory.js menyinkronkan memory.md <-> data/memory.json, menjaga proteksi kasta, dan mengenali member lewat user_id meski ganti nickname', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-memory-test-'));
  const mdPath = path.join(tempDir, 'memory.md');
  const jsonPath = path.join(tempDir, 'data', 'memory.json');

  try {
    const store = createMemoryStore({ mdPath, jsonPath, maxEntries: 50 });

    const superAdminId = '111111111111111111';
    const discordAdminId = '222222222222222222';
    const regularMemberId = '333333333333333333';
    const botAdminUserIds = new Set([superAdminId]);

    const superAdminMember = {
      id: superAdminId,
      displayName: 'MasRobby',
      user: { username: 'ohbor' },
      permissions: new PermissionsBitField([]),
    };
    const discordAdminMember = {
      id: discordAdminId,
      displayName: 'AdminServer',
      user: { username: 'admin1' },
      permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    };
    const targetMember = {
      id: '444444444444444444',
      displayName: 'ohJIN',
      user: { username: 'ohjin' },
      permissions: new PermissionsBitField([]),
    };
    const regularMember = {
      id: regularMemberId,
      displayName: 'MemberBiasa',
      user: { username: 'biasa' },
      permissions: new PermissionsBitField([]),
    };

    const fakeGuild = {
      id: '900000000000000001',
      ownerId: '999999999999999999',
      members: {
        me: { roles: { highest: { name: 'Aisyah', position: 10 } } },
        fetch: async (id) => {
          if (id === superAdminId) return superAdminMember;
          if (id === discordAdminId) return discordAdminMember;
          if (id === targetMember.id) return targetMember;
          if (id === regularMemberId) return regularMember;
          throw new Error('not found');
        },
      },
    };

    // 1. Member biasa DITOLAK saat minta menyimpan atau melihat memori
    const memberSave = await executeDiscordTool(
      'save_memory',
      { content: 'ingat namaku Budi', target_user: regularMemberId },
      {
        guild: fakeGuild,
        invokerId: regularMemberId,
        invokerMember: regularMember,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(memberSave.ok, false);
    assert.match(memberSave.error, /Akses ditolak/);

    // 2. Super Admin menyimpan fakta tentang @ohJIN -> otomatis terikat ke user_id + sinkron ke memory.md dan data/memory.json
    const superSave = await executeDiscordTool(
      'save_memory',
      {
        content: 'Panggilannya Bang Jaka, jago backend Node.js.',
        target_user: `<@${targetMember.id}>`,
        category: 'member',
      },
      {
        guild: fakeGuild,
        invokerId: superAdminId,
        invokerMember: superAdminMember,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(superSave.ok, true);
    assert.equal(superSave.memory.userId, targetMember.id);
    assert.equal(superSave.memory.lock, 'super_admin');

    const mdContent = await fs.readFile(mdPath, 'utf8');
    const jsonContent = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
    assert.match(mdContent, new RegExp(targetMember.id));
    assert.equal(jsonContent.entries.length, 1);
    assert.equal(jsonContent.entries[0].userId, targetMember.id);

    // 3. Member ganti nickname jadi "NamaBaru123", Aisyah tetap mengenalinya lewat user_id!
    targetMember.displayName = 'NamaBaru123';
    const ctx = await store.getMemoryContext({
      guildId: fakeGuild.id,
      relatedUserIds: [targetMember.id],
    });
    assert.equal(ctx.matchedUsersCount, 1);
    assert.match(ctx.text, /Bang Jaka/);
    assert.match(ctx.text, new RegExp(`user_id:${targetMember.id}`));

    // 4. Discord Admin tidak boleh menghapus atau mengedit catatan yang dikunci Super Admin
    const adminDeleteBlocked = await executeDiscordTool(
      'delete_memory',
      { memory_id: superSave.memory.id },
      {
        guild: fakeGuild,
        invokerId: discordAdminId,
        invokerMember: discordAdminMember,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminDeleteBlocked.ok, false);
    assert.match(adminDeleteBlocked.error, /Super Admin/);

    // 5. Discord Admin boleh menambah dan menghapus catatannya sendiri
    const adminSave = await executeDiscordTool(
      'save_memory',
      { content: 'Jadwal mabar setiap Sabtu malam jam 20:00', category: 'event' },
      {
        guild: fakeGuild,
        invokerId: discordAdminId,
        invokerMember: discordAdminMember,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminSave.ok, true);
    assert.equal(adminSave.memory.lock, 'admin');

    // 6. Edit manual memory.md langsung -> data/memory.json otomatis sinkron ulang saat dibaca!
    const appendedMd =
      (await fs.readFile(mdPath, 'utf8')) +
      '\n- <@555555555555555555> ini Mbak Sinta, koordinator event.\n';
    await fs.writeFile(mdPath, appendedMd, 'utf8');
    // Ubah mtime agar pasti terdeteksi berbeda di filesystem cepat
    const futureDate = new Date(Date.now() + 5000);
    await fs.utimes(mdPath, futureDate, futureDate);

    const listAfterManualEdit = await executeDiscordTool(
      'list_memories',
      {},
      {
        guild: fakeGuild,
        invokerId: discordAdminId,
        invokerMember: discordAdminMember,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(listAfterManualEdit.ok, true);
    assert.equal(listAfterManualEdit.total, 3);
    const manualItem = listAfterManualEdit.memories.find((m) => m.user_id === '555555555555555555');
    assert.ok(manualItem);
    assert.equal(manualItem.lock, 'super_admin');
    assert.match(manualItem.content, /Mbak Sinta/);

    // Pastikan data/memory.json ikut terbarui sesuai editan memory.md
    const updatedJson = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
    assert.equal(updatedJson.entries.length, 3);

    // 7. clear_memories oleh Discord Admin wajib konfirmasi Yes/No & hanya menghapus catatan admin (melindungi Super Admin)
    clearAllPendingConfirmations();
    const clearPending = await executeDiscordTool(
      'clear_memories',
      {},
      {
        guild: fakeGuild,
        invokerId: discordAdminId,
        invokerMember: discordAdminMember,
        botAdminUserIds,
        memoryStore: store,
        confirmed: false,
      }
    );
    assert.equal(clearPending.ok, true);
    assert.equal(clearPending.pending_confirmation, true);

    const clearConfirmed = await executeDiscordTool(
      'clear_memories',
      {},
      {
        guild: fakeGuild,
        invokerId: discordAdminId,
        invokerMember: discordAdminMember,
        botAdminUserIds,
        memoryStore: store,
        confirmed: true,
      }
    );
    assert.equal(clearConfirmed.ok, true);
    assert.equal(clearConfirmed.deleted_count, 1);
    assert.equal(clearConfirmed.skipped_super_admin_locked, 2);

    // Pastikan round-trip render -> parse konsisten
    const parsedBack = parseMemoryMarkdown(
      renderMemoryMarkdown({ memberProfiles: updatedJson.memberProfiles, entries: updatedJson.entries })
    );
    assert.equal(parsedBack.entries.length, 3);

    clearAllPendingConfirmations();
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Data Character Member di memory.md <-> data/memory.json memetakan role dan menegakkan hierarki super_admin > discord_admin > member', async () => {
  assert.equal(normalizeMemberRole('super_admin'), 'super_admin');
  assert.equal(normalizeMemberRole('Administrator'), 'discord_admin');
  assert.equal(normalizeMemberRole('discord_admin'), 'discord_admin');
  assert.equal(normalizeMemberRole('Community Bot'), 'member');
  assert.equal(normalizeMemberRole('Sepuh Coding'), 'member');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-profiles-test-'));
  const mdPath = path.join(tempDir, 'memory.md');
  const jsonPath = path.join(tempDir, 'data', 'memory.json');

  try {
    const superAdminId = '111111111111111111';
    const discordAdminAId = '222222222222222222';
    const discordAdminBId = '333333333333333333';
    const memberAId = '444444444444444444';
    const memberBId = '555555555555555555';
    const botAdminUserIds = new Set([superAdminId]);

    const initialMd = [
      '# Memori Khusus Aisyah',
      '',
      '# Data Character Member',
      '',
      `1. user_id: ${superAdminId}`,
      '- Role: super_admin',
      '- Nickname: Mas Boss',
      '- Gender: Laki laki',
      '- Siapa Dia: Pemilik utama yang paling dihormati',
      '',
      `2. user_id: ${discordAdminAId}`,
      '- Role: administrator',
      '- Nickname: Admin A',
      '- Gender: Cowo',
      '- Siapa Dia: Admin aktif frontend',
      '',
      `3. user_id: ${discordAdminBId}`,
      '- Role: discord_admin',
      '- Nickname: Admin B',
      '- Gender: Cewe',
      '- Siapa Dia: Admin malam',
      '',
      `4. user_id: ${memberAId}`,
      '- Role: Community Bot',
      '- Nickname: Member A',
      '- Gender: Cowo',
      '- Siapa Dia: Suka ngulik server',
      '',
    ].join('\n');
    await fs.writeFile(mdPath, initialMd, 'utf8');

    const store = createMemoryStore({ mdPath, jsonPath, maxEntries: 50 });

    const superMemberObj = {
      id: superAdminId,
      displayName: 'NamaAcakSuper',
      user: { username: 'super' },
      permissions: new PermissionsBitField([]),
    };
    const adminAObj = {
      id: discordAdminAId,
      displayName: 'AdminADisplay',
      user: { username: 'admina' },
      permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    };
    const adminBObj = {
      id: discordAdminBId,
      displayName: 'AdminBDisplay',
      user: { username: 'adminb' },
      permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    };
    const memberAObj = {
      id: memberAId,
      displayName: 'NickLamaA',
      user: { username: 'membera' },
      permissions: new PermissionsBitField([]),
    };
    const memberBObj = {
      id: memberBId,
      displayName: 'NickMemberB',
      user: { username: 'memberb' },
      permissions: new PermissionsBitField([]),
    };

    const fakeGuild = {
      id: '900000000000000009',
      ownerId: '999999999999999999',
      members: {
        me: { roles: { highest: { name: 'Aisyah', position: 10 } } },
        fetch: async (id) => {
          if (id === superAdminId) return superMemberObj;
          if (id === discordAdminAId) return adminAObj;
          if (id === discordAdminBId) return adminBObj;
          if (id === memberAId) return memberAObj;
          if (id === memberBId) return memberBObj;
          throw new Error('not found');
        },
      },
    };

    // 1. Sync awal dari memory.md menormalkan administrator -> discord_admin & Community Bot -> member
    const synced = await store.sync();
    assert.equal(synced.memberProfiles.length, 4);
    assert.equal(synced.memberProfiles[0].calling_user, 'Mas Boss');
    assert.equal(synced.memberProfiles[1].role, 'discord_admin');
    assert.equal(synced.memberProfiles[3].role, 'member');

    // 2. Meski member mengganti nickname Discord, getMemoryContext tetap mengenali user_id & calling_user
    memberAObj.displayName = 'NickBaruSekali';
    const ctx = await store.getMemoryContext({
      guildId: fakeGuild.id,
      relatedUserIds: [memberAId],
    });
    assert.equal(ctx.profileCount, 4);
    assert.equal(ctx.profilesByUserId.get(memberAId).calling_user, 'Member A');
    assert.match(ctx.text, /calling_user:Member A/);
    assert.match(ctx.text, /character_user_id:Suka ngulik server/);

    // 3. Member biasa ditolak total pada seluruh operasi memori
    const memberDenied = await executeDiscordTool(
      'save_member_profile',
      { target_user: memberAId, calling_user: 'Hacker' },
      {
        guild: fakeGuild,
        invokerId: memberAId,
        invokerMember: memberAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(memberDenied.ok, false);
    assert.match(memberDenied.error, /Akses ditolak/);

    // 4. discord_admin A bisa menambah & mengubah profil member B
    const adminAddMemberB = await executeDiscordTool(
      'save_member_profile',
      {
        target_user: `<@${memberBId}>`,
        calling_user: 'Rani',
        gender: 'Perempuan',
        character_user_id: 'Desainer UI',
      },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminAddMemberB.ok, true);
    assert.equal(adminAddMemberB.profile.role, 'member');
    assert.equal(adminAddMemberB.profile.calling_user, 'Rani');

    // 5. discord_admin A bisa memperbarui profil miliknya sendiri (tanpa boleh ubah role)
    const adminEditSelfOk = await executeDiscordTool(
      'save_member_profile',
      {
        target_user: discordAdminAId,
        calling_user: 'Keimal Baru',
        character_user_id: 'Sudah lulus kuliah',
      },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminEditSelfOk.ok, true);
    assert.equal(adminEditSelfOk.profile.calling_user, 'Keimal Baru');
    assert.equal(adminEditSelfOk.profile.role, 'discord_admin');

    const adminEscalateRoleBlocked = await executeDiscordTool(
      'save_member_profile',
      { target_user: discordAdminAId, role: 'super_admin' },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminEscalateRoleBlocked.ok, false);
    assert.match(adminEscalateRoleBlocked.error, /role/i);

    // 6. discord_admin A tidak bisa menyentuh profil super_admin maupun discord_admin B
    const adminEditSuperBlocked = await executeDiscordTool(
      'save_member_profile',
      { target_user: superAdminId, calling_user: 'Bukan Boss' },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminEditSuperBlocked.ok, false);

    const adminEditOtherAdminBlocked = await executeDiscordTool(
      'save_member_profile',
      { target_user: discordAdminBId, calling_user: 'Diganti' },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminEditOtherAdminBlocked.ok, false);

    // 7. discord_admin A hanya boleh hapus profil member, dilarang hapus profil discord_admin (baik sendiri maupun orang lain)
    const adminDeleteSelfBlocked = await executeDiscordTool(
      'delete_member_profile',
      { target_user: discordAdminAId },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminDeleteSelfBlocked.ok, false);

    const adminDeleteOtherAdminBlocked = await executeDiscordTool(
      'delete_member_profile',
      { target_user: discordAdminBId },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminDeleteOtherAdminBlocked.ok, false);

    const adminDeleteMemberOk = await executeDiscordTool(
      'delete_member_profile',
      { target_user: memberBId },
      {
        guild: fakeGuild,
        invokerId: discordAdminAId,
        invokerMember: adminAObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(adminDeleteMemberOk.ok, true);
    assert.equal(adminDeleteMemberOk.deleted_profile.user_id, memberBId);

    // 8. super_admin bebas menghapus profil discord_admin maupun member dan menyinkronkan ulang ke memory.md
    const superDeleteAdminB = await executeDiscordTool(
      'delete_member_profile',
      { target_user: discordAdminBId },
      {
        guild: fakeGuild,
        invokerId: superAdminId,
        invokerMember: superMemberObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(superDeleteAdminB.ok, true);
    assert.equal(superDeleteAdminB.deleted_profile.user_id, discordAdminBId);

    const listAll = await executeDiscordTool(
      'list_memories',
      {},
      {
        guild: fakeGuild,
        invokerId: superAdminId,
        invokerMember: superMemberObj,
        botAdminUserIds,
        memoryStore: store,
      }
    );
    assert.equal(listAll.ok, true);
    assert.equal(listAll.total_profiles, 3);

    const updatedMd = await fs.readFile(mdPath, 'utf8');
    assert.match(updatedMd, /# Data Character Member/);
    assert.match(updatedMd, /Keimal Baru/);
    assert.equal(updatedMd.includes(discordAdminBId), false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('formatSystemTime memformat waktu sistem sesuai timezone server dengan rapi', () => {
  const sampleDate = new Date('2026-11-27T16:56:17.000Z'); // 23:56:17 WIB
  const formattedWib = formatSystemTime(sampleDate, 'Asia/Jakarta');

  assert.match(formattedWib, /Jumat/);
  assert.match(formattedWib, /27 November 2026/);
  assert.match(formattedWib, /23\.56\.17/);
  assert.match(formattedWib, /WIB/);
  assert.match(formattedWib, /\(Asia\/Jakarta\)/);
});

test('whitelist bot by user_id, rem anti-loop, dan kunci kasta member untuk pengirim bot', () => {
  const selfBotId = '990000000000000001';
  const partnerBotId = '880000000000000001';
  const randomBotId = '880000000000000002';
  const humanId = '770000000000000001';

  // Fail-closed saat whitelist kosong
  assert.equal(
    isBotSenderAllowed({
      authorId: partnerBotId,
      isBot: true,
      selfBotId,
      allowedBotIds: [],
    }),
    false
  );

  // Diri sendiri dan webhook selalu ditolak meski masuk daftar
  assert.equal(
    isBotSenderAllowed({
      authorId: selfBotId,
      isBot: true,
      selfBotId,
      allowedBotIds: [selfBotId, partnerBotId],
    }),
    false
  );
  assert.equal(
    isBotSenderAllowed({
      authorId: partnerBotId,
      isBot: true,
      isWebhook: true,
      selfBotId,
      allowedBotIds: [partnerBotId],
    }),
    false
  );

  // Bot ter-whitelist diterima, bot random ditolak, manusia selalu diterima
  assert.equal(
    isBotSenderAllowed({
      authorId: partnerBotId,
      isBot: true,
      selfBotId,
      allowedBotIds: [partnerBotId],
    }),
    true
  );
  assert.equal(
    isBotSenderAllowed({
      authorId: randomBotId,
      isBot: true,
      selfBotId,
      allowedBotIds: [partnerBotId],
    }),
    false
  );
  assert.equal(
    isBotSenderAllowed({
      authorId: humanId,
      isBot: false,
      selfBotId,
      allowedBotIds: [],
    }),
    true
  );

  // Rem anti-loop antar-bot berhenti di batas maxConsecutive dan reset saat manusia mengirim pesan
  const guard = createBotLoopGuard({ windowMs: 60_000 });
  const ch = '660000000000000001';
  assert.equal(guard.canReplyToBot(ch, partnerBotId, 2, 1000).allowed, true);
  guard.recordBotReply(ch, partnerBotId, 1000);
  assert.equal(guard.canReplyToBot(ch, partnerBotId, 2, 2000).allowed, true);
  guard.recordBotReply(ch, partnerBotId, 2000);
  const blocked = guard.canReplyToBot(ch, partnerBotId, 2, 3000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.count, 2);

  // Pesan dari member manusia mereset streak
  guard.recordHumanMessage(ch);
  assert.equal(guard.canReplyToBot(ch, partnerBotId, 2, 4000).allowed, true);

  // TTL window lewat juga otomatis membuka lagi
  guard.recordBotReply(ch, partnerBotId, 5000);
  guard.recordBotReply(ch, partnerBotId, 6000);
  assert.equal(guard.canReplyToBot(ch, partnerBotId, 2, 7000).allowed, false);
  assert.equal(guard.canReplyToBot(ch, partnerBotId, 2, 70_000).allowed, true);

  // Pengirim bot dipaksa selalu kasta member walau punya Administrator Discord atau tercatat di BOT_ADMIN_USER_IDS
  const botAdminMemberObj = {
    id: partnerBotId,
    user: { id: partnerBotId, bot: true },
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
  };
  const forcedMemberAuth = getCallerAuthority({
    invokerId: partnerBotId,
    invokerMember: botAdminMemberObj,
    guild: { ownerId: partnerBotId },
    botAdminUserIds: new Set([partnerBotId]),
    isBot: true,
  });
  assert.deepEqual(forcedMemberAuth, {
    isAuthorizedAdmin: false,
    isSuperAdmin: false,
    isDiscordAdmin: false,
    roleLabel: 'member',
  });

  // Deteksi reply langsung ke bot meski repliedUser ping dimatikan + fallback embed text
  assert.equal(
    isDirectReplyToBot(
      { mentions: { repliedUser: { id: selfBotId } } },
      selfBotId
    ),
    true
  );
  assert.equal(
    isDirectReplyToBot(
      { mentions: { repliedUser: { id: humanId } } },
      selfBotId
    ),
    false
  );
  assert.equal(
    isDirectReplyToBot(
      { mentions: { repliedUser: null } },
      selfBotId,
      { author: { id: selfBotId } }
    ),
    true
  );
  assert.equal(
    isDirectReplyToBot(
      { mentions: { repliedUser: null } },
      selfBotId,
      { author: { id: randomBotId } }
    ),
    false
  );

  const embedText = extractEmbedText({
    embeds: [
      {
        title: 'Status Server',
        description: 'Semua layanan aktif.',
        fields: [{ name: 'Uptime', value: '99.9%' }],
        footer: { text: 'Ibbor Bot' },
      },
    ],
  });
  assert.match(embedText, /Status Server/);
  assert.match(embedText, /Semua layanan aktif/);
  assert.match(embedText, /Uptime: 99\.9%/);
});


