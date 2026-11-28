import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ChannelType, Collection, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { assertBotConfig, loadConfig } from '../src/config.js';
import {
  clearChannelHistory,
  getChannelHistoriesSnapshot,
  getHistoryStats,
  recordConfirmationOutcome,
  updateChannelHistoryMessage,
} from '../src/ai.js';
import { createBotIpcServer } from '../src/ipc/botIpcServer.js';
import {
  buildMusicControlRow,
  playMusicInGuild,
  stopAllMusic,
} from '../src/music/player.js';
import {
  clearAllPendingConfirmations,
  createPendingConfirmation,
  DESTRUCTIVE_TOOLS,
  getConfirmationTtlMs,
} from '../src/tools/confirmations.js';
import {
  discordTools,
  executeDiscordTool,
  getToolsForUser,
} from '../src/tools/discordTools.js';
import {
  acquireImageSlot,
  buildImageCooldownMessage,
  buildImageReadyMessage,
  clearAllImageCooldowns,
  clearImageCooldown,
  completeImageSlot,
  getImageCooldownSnapshot,
} from '../src/tools/imageCooldown.js';
import {
  CONTROL_CATALOG,
  createPermissionsStore,
  DESTRUCTIVE_TOOL_NAMES,
  evaluateControlAccess,
  evaluateToolAccess,
  HIGH_RISK_TOOL_NAMES,
  PUBLIC_DEFAULT_TOOL_NAMES,
  shouldRequireConfirmation,
  TOOL_CATALOG,
} from '../src/tools/permissionRegistry.js';
import { isChannelAllowed } from '../src/utils/discord.js';
import { createPromptLoader } from '../src/utils/prompt.js';
import { createSettingsStore } from '../src/utils/settings.js';

function sendIpcRequest(socketPath, payload) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection({ path: socketPath });
    let buffer = '';

    client.once('error', reject);
    client.on('connect', () => {
      client.write(`${JSON.stringify(payload)}\n`);
    });
    client.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const idx = buffer.indexOf('\n');
      if (idx !== -1) {
        const line = buffer.slice(0, idx);
        client.end();
        resolve(JSON.parse(line));
      }
    });
  });
}

test('loadConfig aman dipanggil tanpa token dan assertBotConfig bersifat fail-closed', () => {
  const cfg = loadConfig({
    ALLOWED_CHANNEL_IDS: '100000000000000001,100000000000000002',
    BOT_ADMIN_USER_IDS: '111111111111111111',
    PANEL_PORT: '3150',
  });

  assert.equal(cfg.discordToken, '');
  assert.equal(cfg.panelPort, 3150);
  assert.equal(cfg.panelHost, '127.0.0.1');
  assert.equal(cfg.allowedChannelIds.size, 2);
  assert.equal(cfg.botAdminUserIds.has('111111111111111111'), true);
  assert.match(cfg.permissionsJsonFile, /data\/permissions\.json$/);
  assert.match(cfg.settingsJsonFile, /data\/settings\.json$/);
  assert.match(cfg.botIpcPath, /data\/runtime\/bot-ipc\.sock$/);

  assert.throws(
    () => assertBotConfig({}, { exitOnError: false }),
    /DISCORD_TOKEN/
  );
});

test('permissionRegistry memiliki 37 tools + 6 controls lengkap dan bootstrap preset aman default', async () => {
  assert.equal(TOOL_CATALOG.length, 37);
  assert.equal(discordTools.length, 37);
  assert.equal(CONTROL_CATALOG.length, 6);
  assert.equal(HIGH_RISK_TOOL_NAMES.size, 20);
  assert.equal(DESTRUCTIVE_TOOL_NAMES.size, 6);
  assert.equal(PUBLIC_DEFAULT_TOOL_NAMES.size, 13);

  const catalogNames = new Set(TOOL_CATALOG.map((t) => t.name));
  for (const tool of discordTools) {
    assert.ok(catalogNames.has(tool.function.name), `Tool ${tool.function.name} harus ada di katalog`);
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-perm-boot-'));
  const permPath = path.join(tempDir, 'permissions.json');

  try {
    const store = createPermissionsStore({
      filePath: permPath,
      botAdminUserIds: new Set(['111111111111111111']),
    });
    const loaded = await store.load();
    assert.equal(loaded.bootstrapped, true);
    const { policy } = loaded;

    let publicCount = 0;
    let adminOnlyCount = 0;
    for (const meta of TOOL_CATALOG) {
      const entry = policy.tools[meta.name];
      assert.equal(entry.enabled, true);
      assert.equal(entry.roles.super_admin, true);
      assert.equal(entry.roles.discord_admin, true);
      if (entry.roles.member) publicCount += 1;
      else adminOnlyCount += 1;
    }
    assert.equal(publicCount, 13);
    assert.equal(adminOnlyCount, 24);

    assert.equal(policy.controls.bypass_image_cooldown.roles.member, false);
    assert.equal(policy.controls.bypass_image_cooldown.roles.super_admin, false);
    assert.equal(policy.controls.music_button_skip.roles.member, true);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('5 Hard Guardrails ditegakkan pada savePermissions, normalisasi disk, dan evaluasi runtime', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-guardrails-'));
  const permPath = path.join(tempDir, 'permissions.json');
  const superAdminId = '111111111111111111';
  const discordAdminId = '222222222222222222';
  const memberId = '333333333333333333';

  try {
    const store = createPermissionsStore({
      filePath: permPath,
      botAdminUserIds: new Set([superAdminId]),
    });
    await store.load();

    // Guardrail 1: super_admin tidak bisa di-set false
    const disableSuper = await store.savePermissions({
      tools: { play_music: { roles: { super_admin: false } } },
    });
    assert.equal(disableSuper.ok, false);
    assert.equal(disableSuper.code, 'GUARDRAIL_VIOLATION');
    assert.deepEqual(disableSuper.details, { role: 'super_admin', toolName: 'play_music' });

    // Guardrail 2: 20 highRisk tools selalu terkunci OFF untuk member (roles.member maupun userOverrides)
    for (const highRiskTool of ['ban_member', 'save_memory', 'purge_messages']) {
      const grantMemberRole = await store.savePermissions({
        tools: { [highRiskTool]: { roles: { member: true } } },
      });
      assert.equal(grantMemberRole.ok, false);
      assert.equal(grantMemberRole.code, 'GUARDRAIL_VIOLATION');
      assert.deepEqual(grantMemberRole.details, { role: 'member', toolName: highRiskTool });

      const grantViaOverride = await store.savePermissions({
        userOverrides: {
          [memberId]: { allowTools: [highRiskTool] },
        },
      });
      assert.equal(grantViaOverride.ok, false);
      assert.equal(grantViaOverride.code, 'GUARDRAIL_VIOLATION');
      assert.equal(grantViaOverride.details.role, 'member');
      assert.equal(grantViaOverride.details.toolName, highRiskTool);
    }

    // Guardrail 3: Untuk 6 DESTRUCTIVE_TOOLS, discord_admin wajib konfirmasi Yes/No, hanya super_admin boleh skip
    for (const destructiveTool of DESTRUCTIVE_TOOLS) {
      const disableAdminConfirm = await store.savePermissions({
        tools: {
          [destructiveTool]: {
            requireConfirmation: { super_admin: false, discord_admin: false },
          },
        },
      });
      assert.equal(disableAdminConfirm.ok, false);
      assert.equal(disableAdminConfirm.code, 'GUARDRAIL_VIOLATION');
      assert.deepEqual(disableAdminConfirm.details, {
        role: 'discord_admin',
        toolName: destructiveTool,
      });

      const disableBoolConfirm = await store.savePermissions({
        tools: { [destructiveTool]: { requireConfirmation: false } },
      });
      assert.equal(disableBoolConfirm.ok, false);
      assert.equal(disableBoolConfirm.code, 'GUARDRAIL_VIOLATION');
    }

    // Mematikan requireConfirmation khusus super_admin SAJA diizinkan
    const allowSuperSkip = await store.savePermissions({
      tools: {
        kick_member: { requireConfirmation: { super_admin: false } },
      },
    });
    assert.equal(allowSuperSkip.ok, true);
    assert.equal(
      shouldRequireConfirmation('kick_member', allowSuperSkip.policy, 'super_admin'),
      false
    );
    assert.equal(
      shouldRequireConfirmation('kick_member', allowSuperSkip.policy, 'discord_admin'),
      true
    );

    // Guardrail 4: Validasi snowflake userOverrides dan channel override
    const badUserKey = await store.savePermissions({
      userOverrides: { bukan_snowflake: { allowTools: ['get_server_info'] } },
    });
    assert.equal(badUserKey.ok, false);
    assert.equal(badUserKey.code, 'VALIDATION_ERROR');

    const badChannelId = await store.savePermissions({
      tools: { generate_image: { allowedChannelIds: ['abc'] } },
    });
    assert.equal(badChannelId.ok, false);
    assert.equal(badChannelId.code, 'VALIDATION_ERROR');

    // Simpan override valid: info tool diberikan ke member tertentu & channel whitelist
    const validSave = await store.savePermissions({
      tools: {
        generate_image: {
          allowedChannelIds: ['500000000000000001'],
          deniedChannelIds: ['500000000000000002'],
        },
      },
      userOverrides: {
        [memberId]: { allowTools: ['get_server_info'], denyTools: ['skip_music'] },
        [superAdminId]: { denyTools: ['ban_member', 'play_music'] },
      },
    });
    assert.equal(validSave.ok, true);

    // super_admin mengabaikan denyTools pada userOverrides
    assert.equal(
      evaluateToolAccess({
        toolName: 'ban_member',
        authority: 'super_admin',
        userId: superAdminId,
        permissions: validSave.policy,
      }).allowed,
      true
    );
    assert.equal(
      evaluateToolAccess({
        toolName: 'play_music',
        authority: 'super_admin',
        userId: superAdminId,
        permissions: validSave.policy,
      }).allowed,
      true
    );

    // member mendapat get_server_info lewat override, tapi ditolak skip_music lewat denyTools
    assert.equal(
      evaluateToolAccess({
        toolName: 'get_server_info',
        authority: 'member',
        userId: memberId,
        permissions: validSave.policy,
      }).allowed,
      true
    );
    assert.equal(
      evaluateToolAccess({
        toolName: 'skip_music',
        authority: 'member',
        userId: memberId,
        permissions: validSave.policy,
      }).allowed,
      false
    );

    // Channel restriction pada generate_image
    assert.equal(
      evaluateToolAccess({
        toolName: 'generate_image',
        authority: 'member',
        userId: memberId,
        channelId: '500000000000000001',
        permissions: validSave.policy,
      }).allowed,
      true
    );
    assert.equal(
      evaluateToolAccess({
        toolName: 'generate_image',
        authority: 'member',
        userId: memberId,
        channelId: '500000000000000002',
        permissions: validSave.policy,
      }).allowed,
      false
    );

    // getToolsForUser dinamis dengan objek context
    const dynamicMemberTools = getToolsForUser({
      authority: 'member',
      userId: memberId,
      channelId: '500000000000000001',
      permissions: validSave.policy,
    }).map((t) => t.function.name);
    assert.ok(dynamicMemberTools.includes('get_server_info'));
    assert.equal(dynamicMemberTools.includes('skip_music'), false);
    assert.equal(dynamicMemberTools.includes('ban_member'), false);

    // Uji edit JSON manual yang mencoba melanggar guardrail tetap dinetralkan saat load!
    const tampered = structuredClone(validSave.policy);
    tampered.tools.ban_member.roles.member = true;
    tampered.tools.ban_member.roles.super_admin = false;
    tampered.tools.ban_member.requireConfirmation.discord_admin = false;
    tampered.userOverrides[memberId].allowTools = ['ban_member', 'get_server_info'];
    await fs.writeFile(permPath, JSON.stringify(tampered, null, 2), 'utf8');
    const future = new Date(Date.now() + 2000);
    await fs.utimes(permPath, future, future);

    const reloaded = await store.load();
    assert.equal(reloaded.policy.tools.ban_member.roles.member, false);
    assert.equal(reloaded.policy.tools.ban_member.roles.super_admin, true);
    assert.equal(reloaded.policy.tools.ban_member.requireConfirmation.discord_admin, true);
    assert.equal(
      evaluateToolAccess({
        toolName: 'ban_member',
        authority: 'member',
        userId: memberId,
        permissions: reloaded.policy,
      }).allowed,
      false
    );
    assert.equal(
      shouldRequireConfirmation('ban_member', reloaded.policy, 'discord_admin'),
      true
    );

    // Uji eksekusi kick_member tanpa Yes/No bagi super_admin vs wajib Yes/No bagi discord_admin
    clearAllPendingConfirmations();
    let kickedBy = null;
    const targetObj = {
      id: memberId,
      displayName: 'Target',
      user: { username: 'target' },
      kickable: true,
      kick: async (reason) => {
        kickedBy = reason;
      },
    };
    const superObj = {
      id: superAdminId,
      displayName: 'Boss',
      permissions: new PermissionsBitField([]),
    };
    const discordAdminObj = {
      id: discordAdminId,
      displayName: 'Admin',
      permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    };
    const fakeGuild = {
      id: 'guild_guard',
      ownerId: '999999999999999999',
      members: {
        me: {
          permissions: new PermissionsBitField([PermissionFlagsBits.KickMembers]),
          roles: { highest: { name: 'Aisyah', position: 10 } },
        },
        fetch: async (id) => {
          if (id === memberId) return targetObj;
          if (id === superAdminId) return superObj;
          if (id === discordAdminId) return discordAdminObj;
          throw new Error('not found');
        },
      },
    };

    const adminKickPending = await executeDiscordTool(
      'kick_member',
      { target: memberId, reason: 'tes' },
      {
        guild: fakeGuild,
        invokerId: discordAdminId,
        invokerMember: discordAdminObj,
        botUserId: 'bot1',
        botAdminUserIds: new Set([superAdminId]),
        permissions: allowSuperSkip.policy,
        confirmed: false,
      }
    );
    assert.equal(adminKickPending.ok, true);
    assert.equal(adminKickPending.pending_confirmation, true);
    assert.equal(kickedBy, null);

    const superKickDirect = await executeDiscordTool(
      'kick_member',
      { target: memberId, reason: 'langsung' },
      {
        guild: fakeGuild,
        invokerId: superAdminId,
        invokerMember: superObj,
        botUserId: 'bot1',
        botAdminUserIds: new Set([superAdminId]),
        permissions: allowSuperSkip.policy,
        confirmed: false,
      }
    );
    assert.equal(superKickDirect.ok, true);
    assert.equal(superKickDirect.pending_confirmation, undefined);
    assert.equal(kickedBy, 'langsung');

    clearAllPendingConfirmations();
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('tutup celah bypass tombol musik: evaluateControlAccess + evaluateToolAccess + buildMusicControlRow', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-music-perm-'));
  const permPath = path.join(tempDir, 'permissions.json');

  try {
    const store = createPermissionsStore({
      filePath: permPath,
      botAdminUserIds: new Set(['111111111111111111']),
    });
    await store.load();

    // Nonaktifkan tombol skip bagi member biasa + nonaktifkan stop secara global
    const updated = await store.savePermissions({
      controls: {
        music_button_skip: { roles: { member: false } },
        music_button_stop: { enabled: false },
      },
    });
    assert.equal(updated.ok, true);

    assert.equal(
      evaluateControlAccess({
        controlName: 'music_button_skip',
        authority: 'member',
        userId: '333333333333333333',
        permissions: updated.policy,
      }).allowed,
      false
    );
    assert.equal(
      evaluateControlAccess({
        controlName: 'music_button_skip',
        authority: 'discord_admin',
        userId: '222222222222222222',
        permissions: updated.policy,
      }).allowed,
      true
    );

    const row = buildMusicControlRow('guild_ctrl_test', {
      controlsEnabled: true,
      controls: updated.policy.controls,
    });
    assert.equal(row.components.length, 4);

    const hiddenRow = buildMusicControlRow('guild_ctrl_test', {
      controlsEnabled: false,
      controls: updated.policy.controls,
    });
    assert.equal(hiddenRow, null);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('settings.js bootstrap dari .env, validasi range, dan isChannelAllowed mode all/whitelist/blacklist', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-settings-'));
  const settingsWithEnvPath = path.join(tempDir, 'settings-env.json');
  const settingsEmptyEnvPath = path.join(tempDir, 'settings-empty.json');

  try {
    const envWithChannels = loadConfig({
      ALLOWED_CHANNEL_IDS: '600000000000000001,600000000000000002',
      ALLOWED_BOT_USER_IDS: '770000000000000001,770000000000000002',
      MAX_HISTORY_MESSAGES: '15',
      IMAGE_COOLDOWN_SECONDS: '90',
    });
    const store1 = createSettingsStore({
      filePath: settingsWithEnvPath,
      envConfig: envWithChannels,
    });
    const boot1 = await store1.load();
    assert.equal(boot1.settings.chat.allowedChannelMode, 'whitelist');
    assert.deepEqual(boot1.settings.chat.allowedChannelIds, [
      '600000000000000001',
      '600000000000000002',
    ]);
    assert.deepEqual(boot1.settings.chat.allowedBotUserIds, [
      '770000000000000001',
      '770000000000000002',
    ]);
    assert.equal(boot1.settings.chat.botMaxConsecutiveReplies, 3);
    assert.equal(boot1.settings.chat.maxHistoryMessages, 15);
    assert.equal(boot1.settings.media.imageCooldownSeconds, 90);

    const envEmpty = loadConfig({});
    const store2 = createSettingsStore({
      filePath: settingsEmptyEnvPath,
      envConfig: envEmpty,
    });
    const boot2 = await store2.load();
    assert.equal(boot2.settings.chat.allowedChannelMode, 'all');
    assert.deepEqual(boot2.settings.chat.allowedChannelIds, []);
    assert.deepEqual(boot2.settings.chat.allowedBotUserIds, []);
    assert.equal(boot2.settings.chat.botMaxConsecutiveReplies, 3);

    // Validasi range angka ditolak bila melampaui batas
    for (const invalidPatch of [
      { chat: { maxHistoryMessages: 51 } },
      { chat: { maxHistoryMessages: -1 } },
      { chat: { maxToolRounds: 0 } },
      { chat: { aiTimeoutMs: 1000 } },
      { chat: { allowedBotUserIds: ['bukan-bot-id'] } },
      { chat: { botMaxConsecutiveReplies: 0 } },
      { chat: { botMaxConsecutiveReplies: 11 } },
      { memory: { maxEntries: 5 } },
      { media: { imageCooldownSeconds: 4000 } },
      { confirmations: { ttlSeconds: 5 } },
      { music: { defaultVolume: 200 } },
      { music: { maxQueueSize: 0 } },
      { music: { maxPlaylistImport: 99 } },
      { chat: { allowedChannelMode: 'unknown_mode' } },
      { chat: { allowedChannelIds: ['invalid_channel'] } },
    ]) {
      const bad = await store2.saveSettings(invalidPatch);
      assert.equal(bad.ok, false);
      assert.equal(bad.code, 'VALIDATION_ERROR');
    }

    // Uji mode channel filter all / whitelist / blacklist
    assert.equal(
      isChannelAllowed('600000000000000099', {
        allowedChannelMode: 'all',
        allowedChannelIds: ['600000000000000001'],
        ignoredChannelIds: ['600000000000000099'],
      }),
      true
    );
    assert.equal(
      isChannelAllowed('600000000000000001', {
        allowedChannelMode: 'whitelist',
        allowedChannelIds: ['600000000000000001'],
        ignoredChannelIds: [],
      }),
      true
    );
    assert.equal(
      isChannelAllowed('600000000000000099', {
        allowedChannelMode: 'whitelist',
        allowedChannelIds: ['600000000000000001'],
        ignoredChannelIds: [],
      }),
      false
    );
    assert.equal(
      isChannelAllowed('600000000000000099', {
        allowedChannelMode: 'blacklist',
        allowedChannelIds: [],
        ignoredChannelIds: ['600000000000000099'],
      }),
      false
    );
    assert.equal(
      isChannelAllowed('600000000000000001', {
        allowedChannelMode: 'blacklist',
        allowedChannelIds: [],
        ignoredChannelIds: ['600000000000000099'],
      }),
      true
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('imageCooldown dinamis, bypass flag, clearImageCooldown, confirmations TTL, & prompt metadata', async () => {
  clearAllImageCooldowns();
  clearAllPendingConfirmations();

  const userA = '300000000000000001';
  const userB = '300000000000000002';
  const now = 1_700_000_000_000;

  assert.equal(acquireImageSlot(userA, now).ok, true);
  completeImageSlot(userA, true, 120_000, now);

  const mid = acquireImageSlot(userA, now + 10_000);
  assert.equal(mid.ok, false);
  assert.equal(mid.totalCooldownSeconds, 120);
  assert.match(mid.message, /Cooldown 2 Menit/);
  assert.match(mid.message, /120 detik \(2 menit\)/);
  assert.match(mid.message, /110 detik/);

  const custom30 = buildImageCooldownMessage({
    remainingSeconds: 20,
    readyAtUnix: 1700000020,
    totalCooldownSeconds: 30,
  });
  assert.match(custom30, /Cooldown 30 Detik/);
  assert.match(custom30, /30 detik/);
  assert.match(buildImageReadyMessage(120), /Jeda 2 menit sudah selesai/);

  // Bypass mengizinkan user tetap membuat gambar meski cooldown aktif
  assert.equal(acquireImageSlot(userA, now + 10_000, { bypass: true }).ok, true);
  completeImageSlot(userA, true, 120_000, now + 10_000, { bypass: true });

  // Snapshot & clear per user
  assert.equal(acquireImageSlot(userB, now).ok, true);
  completeImageSlot(userB, true, 45_000, now);
  const snap = getImageCooldownSnapshot(now + 5_000);
  assert.equal(snap.count, 2);

  const clearedOne = clearImageCooldown(userA);
  assert.equal(clearedOne.clearedCount, 1);
  assert.equal(getImageCooldownSnapshot(now + 5_000).count, 1);
  clearImageCooldown();
  assert.equal(getImageCooldownSnapshot(now + 5_000).count, 0);

  // Confirmations TTL dinamis
  const ttlMs = getConfirmationTtlMs({ confirmations: { ttlSeconds: 120 } });
  assert.equal(ttlMs, 120_000);
  const entry = createPendingConfirmation({
    toolName: 'kick_member',
    args: { target: userA },
    summary: 'Kick target',
    invokerId: userB,
    guildId: 'g1',
    ttlMs,
  });
  assert.equal(entry.ttlSeconds, 120);
  clearAllPendingConfirmations();
  clearAllImageCooldowns();

  // Prompt setFallbackPrompt & metadata
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-prompt-meta-'));
  try {
    const loader = createPromptLoader({
      filePath: path.join(tempDir, 'prompt.md'),
      fallbackPrompt: 'Prompt Awal',
    });
    const r1 = await loader.load();
    assert.equal(r1.source, 'fallback');
    assert.equal(r1.text, 'Prompt Awal');
    assert.ok(r1.sha256);
    assert.ok(r1.sizeBytes > 0);

    loader.setFallbackPrompt('Prompt Dinamis Baru');
    const r2 = await loader.load();
    assert.equal(r2.text, 'Prompt Dinamis Baru');
    assert.equal(r2.changed, true);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('botIpcServer UDS end-to-end menangani overview, guilds, guildResources, guildMembers, musik, clear, & shutdown', async () => {
  stopAllMusic();
  clearAllImageCooldowns();

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-ipc-test-'));
  const socketPath = path.join(tempDir, 'bot-ipc.sock');

  const voiceChannel = {
    id: '700000000000000001',
    name: 'Musik Lounge',
    type: ChannelType.GuildVoice,
    parentId: '700000000000000099',
    rawPosition: 2,
    userLimit: 0,
    members: new Collection(),
    permissionsFor: () =>
      new PermissionsBitField([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
      ]),
  };
  const catChannel = {
    id: '700000000000000099',
    name: 'Kategori Musik',
    type: ChannelType.GuildCategory,
    parentId: null,
    rawPosition: 0,
  };
  const textChannel = {
    id: '700000000000000002',
    name: 'bot-chat',
    type: ChannelType.GuildText,
    parentId: '700000000000000099',
    rawPosition: 1,
    send: async () => {},
  };

  const member1 = {
    id: '800000000000000001',
    displayName: 'Mas Robby',
    user: { username: 'robby', globalName: 'Mas Robby', bot: false },
    roles: { highest: { name: 'Founder', position: 5 } },
    voice: { channelId: voiceChannel.id, channel: voiceChannel, fetch: async () => member1.voice },
  };
  const member2 = {
    id: '800000000000000002',
    displayName: 'Budi Santoso',
    user: { username: 'budi_s', globalName: 'Budi', bot: false },
    roles: { highest: { name: 'Member', position: 1 } },
    voice: { channelId: null, channel: null, fetch: async () => member2.voice },
  };
  const partnerBot = {
    id: '800000000000000003',
    displayName: 'Ibbor Bot',
    user: { username: 'ibborbot', globalName: 'Ibbor Bot', bot: true },
    roles: { highest: { name: 'Bot', position: 2 } },
    voice: { channelId: null, channel: null, fetch: async () => partnerBot.voice },
  };

  const botMember = {
    id: '900000000000000099',
    displayName: 'Aisyah',
    user: { username: 'aisyah', globalName: 'Aisyah', bot: true },
    permissions: new PermissionsBitField([PermissionFlagsBits.Administrator]),
    roles: { highest: { name: 'Aisyah', position: 10 } },
    voice: { channelId: null, channel: null, fetch: async () => botMember.voice },
  };

  const roleEveryone = { id: '900000000000000001', name: '@everyone', position: 0, hexColor: '#000000', managed: false };
  const roleVip = { id: '910000000000000001', name: 'VIP', position: 3, hexColor: '#D62028', managed: false };

  const fakeGuild = {
    id: '900000000000000001',
    name: 'Server Test Aisyah',
    memberCount: 25,
    ownerId: member1.id,
    voiceAdapterCreator: () => ({}),
    channels: {
      fetch: async (id) => {
        const col = new Collection([
          [catChannel.id, catChannel],
          [textChannel.id, textChannel],
          [voiceChannel.id, voiceChannel],
        ]);
        return id ? col.get(id) || null : col;
      },
    },
    roles: {
      fetch: async () =>
        new Collection([
          [roleEveryone.id, roleEveryone],
          [roleVip.id, roleVip],
        ]),
    },
    members: {
      me: botMember,
      cache: new Collection([
        [member1.id, member1],
        [member2.id, member2],
        [partnerBot.id, partnerBot],
        [botMember.id, botMember],
      ]),
      fetch: async (id) => {
        if (id === member1.id) return member1;
        if (id === member2.id) return member2;
        if (id === partnerBot.id) return partnerBot;
        if (id === botMember.id) return botMember;
        throw new Error('not found');
      },
      search: async ({ query }) => {
        const q = query.toLowerCase();
        const matches = [member1, member2, partnerBot, botMember].filter((m) =>
          m.displayName.toLowerCase().includes(q) || m.user.username.toLowerCase().includes(q)
        );
        return new Collection(matches.map((m) => [m.id, m]));
      },
    },
  };

  let activeConn = null;
  const fakePlayer = {
    state: { status: 'idle' },
    listeners: new Map(),
    on(evt, fn) {
      this.listeners.set(evt, fn);
    },
    play() {
      this.state.status = 'playing';
      this.listeners.get('playing')?.();
    },
    pause() {
      this.state.status = 'paused';
      this.listeners.get('paused')?.();
    },
    unpause() {
      this.state.status = 'playing';
      this.listeners.get('playing')?.();
    },
    stop() {
      this.state.status = 'idle';
      this.listeners.get('idle')?.();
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
      activeConn = { joinConfig: { channelId }, state: { status: 'ready' }, on: () => {}, subscribe: () => {}, destroy: () => { activeConn = null; } };
      return activeConn;
    },
    entersState: async (c) => c,
  };

  await playMusicInGuild({
    guild: fakeGuild,
    textChannel,
    invokerMember: member1,
    invokerName: 'Mas Robby',
    isAdmin: true,
    query: 'Test Song',
    voiceDeps: fakeVoiceDeps,
    trackResolver: async () => [
      {
        title: 'Test Song One',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        durationSeconds: 180,
        durationText: '3:00',
        author: 'Band Test',
        isLive: false,
        requestedById: member1.id,
        requestedByName: 'Mas Robby',
      },
    ],
    streamFactory: () => ({
      resource: { volume: { setVolume: () => {} }, playStream: { once: () => {} } },
      cleanup: () => {},
      getError: () => null,
    }),
  });

  let historyClearedWith = undefined;
  let shutdownCalled = false;

  const fakeClient = {
    isReady: () => true,
    user: { id: botMember.id, tag: 'Aisyah#0001' },
    ws: { ping: 42 },
    guilds: { cache: new Collection([[fakeGuild.id, fakeGuild]]) },
  };

  const ipcServer = createBotIpcServer({
    socketPath,
    client: fakeClient,
    clearHistory: (channelId) => {
      historyClearedWith = channelId;
      return { ok: true, clearedCount: 1, remainingChannels: 0 };
    },
    getHistoryStats: () => ({ trackedChannels: 2 }),
    onShutdown: () => {
      shutdownCalled = true;
    },
  });

  try {
    await ipcServer.start();
    const sockStat = await fs.stat(socketPath);
    assert.equal(sockStat.mode & 0o777, 0o600);

    const overview = await sendIpcRequest(socketPath, { id: '1', action: 'overview' });
    assert.equal(overview.ok, true);
    assert.equal(overview.data.online, true);
    assert.equal(overview.data.tag, 'Aisyah#0001');
    assert.equal(overview.data.musicActiveGuilds, 1);

    const guilds = await sendIpcRequest(socketPath, { id: '2', action: 'guilds' });
    assert.equal(guilds.ok, true);
    assert.equal(guilds.data.guilds.length, 1);

    const resources = await sendIpcRequest(socketPath, {
      id: '3',
      action: 'guildResources',
      params: { guildId: fakeGuild.id },
    });
    assert.equal(resources.ok, true);
    assert.equal(resources.data.channels.length, 3);
    const textRes = resources.data.channels.find((c) => c.id === textChannel.id);
    assert.equal(textRes.parentId, catChannel.id);
    assert.equal(textRes.parentName, 'Kategori Musik');
    assert.equal(textRes.position, 1);
    assert.equal(resources.data.roles.length, 1);
    assert.equal(resources.data.roles[0].name, 'VIP');

    const memberById = await sendIpcRequest(socketPath, {
      id: '4',
      action: 'guildMembers',
      params: { guildId: fakeGuild.id, q: member1.id },
    });
    assert.equal(memberById.ok, true);
    assert.equal(memberById.data.members[0].userId, member1.id);

    const botsOnlyRes = await sendIpcRequest(socketPath, {
      id: '4b',
      action: 'guildMembers',
      params: { guildId: fakeGuild.id, onlyBots: true },
    });
    assert.equal(botsOnlyRes.ok, true);
    assert.equal(botsOnlyRes.data.members.length, 1);
    assert.equal(botsOnlyRes.data.members[0].userId, partnerBot.id);
    assert.equal(botsOnlyRes.data.members[0].bot, true);

    const membersByIds = await sendIpcRequest(socketPath, {
      id: '5',
      action: 'guildMembers',
      params: { guildId: fakeGuild.id, ids: [member1.id, member2.id] },
    });
    assert.equal(membersByIds.ok, true);
    assert.equal(membersByIds.data.members.length, 2);

    const sessions = await sendIpcRequest(socketPath, { id: '6', action: 'musicSessions' });
    assert.equal(sessions.ok, true);
    assert.equal(sessions.data.sessions.length, 1);
    assert.equal(sessions.data.sessions[0].currentTrack.title, 'Test Song One');

    const badVol = await sendIpcRequest(socketPath, {
      id: '7',
      action: 'musicAction',
      params: { guildId: fakeGuild.id, action: 'set_volume', volume: 250 },
    });
    assert.equal(badVol.ok, false);
    assert.equal(badVol.error.code, 'VALIDATION_ERROR');

    const setVol = await sendIpcRequest(socketPath, {
      id: '8',
      action: 'musicAction',
      params: { guildId: fakeGuild.id, action: 'set_volume', volume: 65 },
    });
    assert.equal(setVol.ok, true);
    assert.equal(setVol.data.volume, 65);

    const setLoop = await sendIpcRequest(socketPath, {
      id: '9',
      action: 'musicAction',
      params: { guildId: fakeGuild.id, action: 'set_loop', mode: 'track' },
    });
    assert.equal(setLoop.ok, true);
    assert.equal(setLoop.data.loop_mode, 'track');

    const pauseRes = await sendIpcRequest(socketPath, {
      id: '10',
      action: 'musicAction',
      params: { guildId: fakeGuild.id, action: 'pause' },
    });
    assert.equal(pauseRes.ok, true);

    const resumeRes = await sendIpcRequest(socketPath, {
      id: '11',
      action: 'musicAction',
      params: { guildId: fakeGuild.id, action: 'resume' },
    });
    assert.equal(resumeRes.ok, true);

    const stopRes = await sendIpcRequest(socketPath, {
      id: '12',
      action: 'musicAction',
      params: { guildId: fakeGuild.id, action: 'stop' },
    });
    assert.equal(stopRes.ok, true);

    const clearHistRes = await sendIpcRequest(socketPath, {
      id: '13',
      action: 'clearHistory',
      params: { channelId: textChannel.id },
    });
    assert.equal(clearHistRes.ok, true);
    assert.equal(historyClearedWith, textChannel.id);

    const clearCdRes = await sendIpcRequest(socketPath, {
      id: '14',
      action: 'clearImageCooldown',
      params: {},
    });
    assert.equal(clearCdRes.ok, true);

    const shutRes = await sendIpcRequest(socketPath, { id: '15', action: 'shutdown' });
    assert.equal(shutRes.ok, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shutdownCalled, true);

    await ipcServer.stop();
    await assert.rejects(() => fs.stat(socketPath), { code: 'ENOENT' });
  } finally {
    await ipcServer.stop().catch(() => {});
    stopAllMusic();
    clearAllImageCooldowns();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('src/ai.js getChannelHistoriesSnapshot & updateChannelHistoryMessage mengelola konteks RAM secara aman', () => {
  clearChannelHistory();

  try {
    const chA = '710000000000000001';
    const chB = '710000000000000002';

    recordConfirmationOutcome(chA, 'Yes', 'Selesai. Pesan lama sudah dibersihkan.', 10);
    recordConfirmationOutcome(
      chB,
      'Yes',
      [
        { type: 'text', text: 'Ini gambar hasil generate.' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' } },
      ],
      10
    );

    const allSnap = getChannelHistoriesSnapshot();
    assert.equal(allSnap.length, 2);

    const singleSnap = getChannelHistoriesSnapshot(chA);
    assert.equal(singleSnap.length, 1);
    assert.equal(singleSnap[0].channelId, chA);
    assert.equal(singleSnap[0].messageCount, 2);
    assert.equal(singleSnap[0].messages[0].role, 'user');
    assert.equal(singleSnap[0].messages[1].role, 'assistant');
    assert.match(singleSnap[0].messages[1].content, /Selesai\. Pesan lama/);

    // Multimodal image_url diringkas menjadi teks aman tanpa base64
    const multiSnap = getChannelHistoriesSnapshot(chB);
    assert.equal(multiSnap.length, 1);
    assert.equal(multiSnap[0].messages[1].content.includes('data:image/png'), false);
    assert.match(multiSnap[0].messages[1].content, /\[Gambar terlampir\]/);

    // Channel tidak ada -> array kosong
    assert.deepEqual(getChannelHistoriesSnapshot('799999999999999999'), []);

    // Validasi error updateChannelHistoryMessage
    assert.equal(updateChannelHistoryMessage('', 0, 'ok').code, 'VALIDATION_ERROR');
    assert.equal(updateChannelHistoryMessage('799999999999999999', 0, 'ok').code, 'HISTORY_CHANNEL_NOT_FOUND');
    assert.equal(updateChannelHistoryMessage(chA, -1, 'ok').code, 'VALIDATION_ERROR');
    assert.equal(updateChannelHistoryMessage(chA, '0', 'ok').code, 'VALIDATION_ERROR');
    assert.equal(updateChannelHistoryMessage(chA, 99, 'ok').code, 'VALIDATION_ERROR');
    assert.equal(updateChannelHistoryMessage(chA, 1, '   ').code, 'VALIDATION_ERROR');
    assert.equal(updateChannelHistoryMessage(chA, 1, 'abc\0def').code, 'VALIDATION_ERROR');
    assert.equal(updateChannelHistoryMessage(chA, 1, 'x'.repeat(4001)).code, 'VALIDATION_ERROR');

    // Update valid pada teks normal & multimodal
    const updatedA = updateChannelHistoryMessage(chA, 1, '  Konteks baru yang sudah dirapikan  ');
    assert.equal(updatedA.ok, true);
    assert.equal(updatedA.channelId, chA);
    assert.equal(updatedA.updatedMessage.index, 1);
    assert.equal(updatedA.updatedMessage.role, 'assistant');
    assert.equal(updatedA.updatedMessage.content, 'Konteks baru yang sudah dirapikan');
    assert.equal(updatedA.messages.length, 2);

    const updatedB = updateChannelHistoryMessage(chB, 1, 'Ringkasan gambar sudah diedit admin');
    assert.equal(updatedB.ok, true);
    assert.equal(updatedB.updatedMessage.content, 'Ringkasan gambar sudah diedit admin');
    assert.equal(
      getChannelHistoriesSnapshot(chB)[0].messages[1].content,
      'Ringkasan gambar sudah diedit admin'
    );
  } finally {
    clearChannelHistory();
  }
});

test('botIpcServer IPC baru: channelMessages, editBotMessage, sendBotMessage, deleteBotMessage, getRuntimeHistory, & updateRuntimeHistory', async () => {
  clearChannelHistory();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-ipc-chat-'));
  const socketPath = path.join(tempDir, 'bot-ipc.sock');

  const botUserId = '900000000000000099';
  const otherUserId = '800000000000000001';
  const textChannelId = '720000000000000001';
  const noPermChannelId = '720000000000000002';
  const catChannelId = '720000000000000003';
  const dmChannelId = '720000000000000004';
  const guildId = '900000000000000001';

  const fakeGuild = {
    id: guildId,
    name: 'Server Chat Test',
    members: {
      me: { id: botUserId },
    },
  };

  const makeMockMessage = ({
    id,
    authorId,
    username,
    displayName,
    isBot = false,
    content,
    createdAt,
    editedAt = null,
    reference = null,
    attachments = new Collection(),
    embeds = [],
  }) => {
    const msg = {
      id,
      channelId: textChannelId,
      guildId,
      author: {
        id: authorId,
        username,
        globalName: displayName,
        bot: isBot,
      },
      member: { displayName },
      content,
      cleanContent: content,
      createdAt,
      createdTimestamp: createdAt.getTime(),
      editedAt,
      editedTimestamp: editedAt ? editedAt.getTime() : null,
      reference,
      attachments,
      embeds,
      editCalls: [],
      deleted: false,
      edit: async (payload) => {
        msg.editCalls.push(payload);
        msg.content = payload.content;
        msg.cleanContent = payload.content;
        msg.editedAt = new Date('2026-11-28T10:15:00.000Z');
        msg.editedTimestamp = msg.editedAt.getTime();
        return msg;
      },
      delete: async () => {
        msg.deleted = true;
        messagesStore.delete(msg.id);
        return msg;
      },
    };
    return msg;
  };

  const msg1 = makeMockMessage({
    id: '100000000000000001',
    authorId: otherUserId,
    username: 'robby',
    displayName: 'Mas Robby',
    content: 'Halo Aisyah, tolong cek laporan server hari ini dong! '.repeat(3).trim(),
    createdAt: new Date('2026-11-28T10:00:00.000Z'),
  });
  const msg2 = makeMockMessage({
    id: '100000000000000002',
    authorId: botUserId,
    username: 'aisyah',
    displayName: 'Aisyah',
    isBot: true,
    content: 'Siap Mas Robby! Laporan server aman terkendali.',
    createdAt: new Date('2026-11-28T10:01:00.000Z'),
    reference: { messageId: msg1.id },
    attachments: new Collection([
      [
        'att_1',
        {
          id: 'att_1',
          name: 'laporan.txt',
          contentType: 'text/plain',
          size: 512,
          url: 'https://cdn.discordapp.com/attachments/1/2/laporan.txt',
        },
      ],
    ]),
    embeds: [{ title: 'Ringkasan' }],
  });
  const msg3 = makeMockMessage({
    id: '100000000000000003',
    authorId: otherUserId,
    username: 'robby',
    displayName: 'Mas Robby',
    content: 'Mantap terima kasih!',
    createdAt: new Date('2026-11-28T10:02:00.000Z'),
    reference: { messageId: '100000000000000000' }, // tidak ada di cache
  });

  const messagesStore = new Map([
    [msg1.id, msg1],
    [msg2.id, msg2],
    [msg3.id, msg3],
  ]);

  const sendCalls = [];
  let nextSentSeq = 4;

  const textChannel = {
    id: textChannelId,
    name: 'obrolan-umum',
    type: ChannelType.GuildText,
    guild: fakeGuild,
    isTextBased: () => true,
    isDMBased: () => false,
    isThread: () => false,
    permissionsFor: () =>
      new PermissionsBitField([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
      ]),
    messages: {
      cache: new Collection([[msg1.id, msg1], [msg2.id, msg2], [msg3.id, msg3]]),
      fetch: async (arg) => {
        if (typeof arg === 'string') {
          return messagesStore.get(arg) || null;
        }
        const limit = arg?.limit ?? 40;
        const before = arg?.before || null;
        // Simulasikan urutan Discord API (terbaru -> terlama)
        let ordered = [...messagesStore.values()].sort(
          (a, b) => b.createdTimestamp - a.createdTimestamp
        );
        if (before) {
          const pivot = messagesStore.get(before);
          if (pivot) {
            ordered = ordered.filter((m) => m.createdTimestamp < pivot.createdTimestamp);
          }
        }
        const sliced = ordered.slice(0, limit);
        return new Collection(sliced.map((m) => [m.id, m]));
      },
    },
    send: async (payload) => {
      sendCalls.push(payload);
      const id = `10000000000000000${nextSentSeq++}`;
      const created = makeMockMessage({
        id,
        authorId: botUserId,
        username: 'aisyah',
        displayName: 'Aisyah',
        isBot: true,
        content: payload.content,
        createdAt: new Date('2026-11-28T10:05:00.000Z'),
        reference: payload.reply?.messageReference
          ? { messageId: payload.reply.messageReference }
          : null,
      });
      messagesStore.set(id, created);
      textChannel.messages.cache.set(id, created);
      return created;
    },
  };

  const noPermChannel = {
    id: noPermChannelId,
    name: 'privat-admin',
    type: ChannelType.GuildText,
    guild: fakeGuild,
    isTextBased: () => true,
    isDMBased: () => false,
    permissionsFor: () => new PermissionsBitField([PermissionFlagsBits.ViewChannel]),
    messages: { cache: new Collection(), fetch: async () => new Collection() },
  };

  const categoryChannel = {
    id: catChannelId,
    name: 'Kategori',
    type: ChannelType.GuildCategory,
    guild: fakeGuild,
    isTextBased: () => false,
    isDMBased: () => false,
  };

  const dmChannel = {
    id: dmChannelId,
    name: 'DM',
    guild: null,
    isTextBased: () => true,
    isDMBased: () => true,
    messages: { cache: new Collection(), fetch: async () => new Collection() },
  };

  const channelsMap = new Map([
    [textChannelId, textChannel],
    [noPermChannelId, noPermChannel],
    [catChannelId, categoryChannel],
    [dmChannelId, dmChannel],
  ]);

  const fakeClient = {
    isReady: () => true,
    user: { id: botUserId, username: 'Aisyah', tag: 'Aisyah#0001' },
    ws: { ping: 20 },
    guilds: { cache: new Collection([[guildId, fakeGuild]]) },
    channels: {
      cache: new Collection(),
      fetch: async (id) => channelsMap.get(id) || null,
    },
  };

  recordConfirmationOutcome(textChannelId, 'Yes', 'Konteks awal RAM');

  const ipcServer = createBotIpcServer({
    socketPath,
    client: fakeClient,
    clearHistory: clearChannelHistory,
    getHistoryStats,
    getHistoriesSnapshot: getChannelHistoriesSnapshot,
    updateHistoryMessage: updateChannelHistoryMessage,
  });

  try {
    await ipcServer.start();

    // 1. channelMessages urutan kronologis, replyTo, editable/deletable, pagination before
    const msgsRes = await sendIpcRequest(socketPath, {
      id: 'm1',
      action: 'channelMessages',
      params: { channelId: textChannelId, limit: 2 },
    });
    assert.equal(msgsRes.ok, true);
    assert.equal(msgsRes.data.channelId, textChannelId);
    assert.equal(msgsRes.data.channelName, 'obrolan-umum');
    assert.equal(msgsRes.data.guildName, 'Server Chat Test');
    assert.equal(msgsRes.data.hasMore, true);
    assert.equal(msgsRes.data.messages.length, 2);
    // Urutan terlama -> terbaru (msg2 lalu msg3 untuk 2 pesan terbaru)
    assert.equal(msgsRes.data.messages[0].id, msg2.id);
    assert.equal(msgsRes.data.messages[1].id, msg3.id);
    assert.equal(msgsRes.data.oldestId, msg2.id);
    assert.equal(msgsRes.data.messages[0].author.isSelf, true);
    assert.equal(msgsRes.data.messages[0].editable, true);
    assert.equal(msgsRes.data.messages[0].deletable, true);
    assert.equal(msgsRes.data.messages[0].attachments.length, 1);
    assert.equal(msgsRes.data.messages[0].embedsCount, 1);
    assert.equal(msgsRes.data.messages[0].replyTo.id, msg1.id);
    assert.equal(msgsRes.data.messages[0].replyTo.authorName, 'Mas Robby');
    assert.ok(msgsRes.data.messages[0].replyTo.preview.length <= 120);
    assert.equal(msgsRes.data.messages[1].author.isSelf, false);
    assert.equal(msgsRes.data.messages[1].editable, false);
    assert.equal(msgsRes.data.messages[1].deletable, false);
    assert.deepEqual(msgsRes.data.messages[1].replyTo, {
      id: '100000000000000000',
      authorName: null,
      preview: null,
    });

    const olderRes = await sendIpcRequest(socketPath, {
      id: 'm2',
      action: 'channelMessages',
      params: { channelId: textChannelId, limit: 2, before: msgsRes.data.oldestId },
    });
    assert.equal(olderRes.ok, true);
    assert.equal(olderRes.data.messages.length, 1);
    assert.equal(olderRes.data.messages[0].id, msg1.id);
    assert.equal(olderRes.data.hasMore, false);

    // Tolak non-text, DM, dan missing permission
    const catErr = await sendIpcRequest(socketPath, {
      id: 'm3',
      action: 'channelMessages',
      params: { channelId: catChannelId },
    });
    assert.equal(catErr.ok, false);
    assert.equal(catErr.error.code, 'UNSUPPORTED_CHANNEL_TYPE');

    const dmErr = await sendIpcRequest(socketPath, {
      id: 'm4',
      action: 'channelMessages',
      params: { channelId: dmChannelId },
    });
    assert.equal(dmErr.ok, false);
    assert.equal(dmErr.error.code, 'UNSUPPORTED_CHANNEL_TYPE');

    const permErr = await sendIpcRequest(socketPath, {
      id: 'm5',
      action: 'channelMessages',
      params: { channelId: noPermChannelId },
    });
    assert.equal(permErr.ok, false);
    assert.equal(permErr.status, 403);
    assert.equal(permErr.error.code, 'DISCORD_PERMISSION_DENIED');

    // 2. editBotMessage: sukses untuk pesan Aisyah + allowedMentions, tolak member lain 403, tolak > 2000 char
    const editOk = await sendIpcRequest(socketPath, {
      id: 'e1',
      action: 'editBotMessage',
      params: {
        channelId: textChannelId,
        messageId: msg2.id,
        content: 'Laporan server sudah diperbarui oleh Mas Robby.',
      },
    });
    assert.equal(editOk.ok, true);
    assert.equal(editOk.data.message.content, 'Laporan server sudah diperbarui oleh Mas Robby.');
    assert.ok(editOk.data.message.editedAt);
    assert.deepEqual(msg2.editCalls[0], {
      content: 'Laporan server sudah diperbarui oleh Mas Robby.',
      allowedMentions: { parse: [] },
    });

    const editOther = await sendIpcRequest(socketPath, {
      id: 'e2',
      action: 'editBotMessage',
      params: {
        channelId: textChannelId,
        messageId: msg1.id,
        content: 'Coba ubah pesan orang',
      },
    });
    assert.equal(editOther.ok, false);
    assert.equal(editOther.status, 403);
    assert.equal(editOther.error.code, 'ONLY_SELF_MESSAGE_EDITABLE');

    const editTooLong = await sendIpcRequest(socketPath, {
      id: 'e3',
      action: 'editBotMessage',
      params: {
        channelId: textChannelId,
        messageId: msg2.id,
        content: 'a'.repeat(2001),
      },
    });
    assert.equal(editTooLong.ok, false);
    assert.equal(editTooLong.error.code, 'VALIDATION_ERROR');

    // 3. sendBotMessage: kirim & reply aman + validasi snowflake replyToMessageId
    const sendOk = await sendIpcRequest(socketPath, {
      id: 's1',
      action: 'sendBotMessage',
      params: {
        channelId: textChannelId,
        content: 'Halo semuanya, ini pesan dari panel!',
        replyToMessageId: msg1.id,
      },
    });
    assert.equal(sendOk.ok, true);
    assert.equal(sendOk.data.message.content, 'Halo semuanya, ini pesan dari panel!');
    assert.equal(sendOk.data.message.replyTo.id, msg1.id);
    assert.deepEqual(sendCalls[0], {
      content: 'Halo semuanya, ini pesan dari panel!',
      reply: { messageReference: msg1.id, failIfNotExists: false },
      allowedMentions: { parse: [] },
    });

    const sendBadReply = await sendIpcRequest(socketPath, {
      id: 's2',
      action: 'sendBotMessage',
      params: {
        channelId: textChannelId,
        content: 'Tes reply invalid',
        replyToMessageId: 'bukan-snowflake',
      },
    });
    assert.equal(sendBadReply.ok, false);
    assert.equal(sendBadReply.error.code, 'VALIDATION_ERROR');

    // 4. deleteBotMessage: sukses untuk pesan Aisyah, tolak 403 untuk pesan member lain
    const delOther = await sendIpcRequest(socketPath, {
      id: 'd1',
      action: 'deleteBotMessage',
      params: { channelId: textChannelId, messageId: msg1.id },
    });
    assert.equal(delOther.ok, false);
    assert.equal(delOther.status, 403);
    assert.equal(delOther.error.code, 'ONLY_SELF_MESSAGE_DELETABLE');

    const delOk = await sendIpcRequest(socketPath, {
      id: 'd2',
      action: 'deleteBotMessage',
      params: { channelId: textChannelId, messageId: msg2.id },
    });
    assert.equal(delOk.ok, true);
    assert.deepEqual(delOk.data, {
      deleted: true,
      channelId: textChannelId,
      messageId: msg2.id,
    });
    assert.equal(msg2.deleted, true);

    // 5. getRuntimeHistory & updateRuntimeHistory
    const ramGet = await sendIpcRequest(socketPath, {
      id: 'r1',
      action: 'getRuntimeHistory',
      params: { channelId: textChannelId },
    });
    assert.equal(ramGet.ok, true);
    assert.equal(ramGet.data.channels.length, 1);
    assert.equal(ramGet.data.channels[0].messages[1].content, 'Konteks awal RAM');

    const ramPatch = await sendIpcRequest(socketPath, {
      id: 'r2',
      action: 'updateRuntimeHistory',
      params: {
        channelId: textChannelId,
        index: 1,
        content: 'Konteks RAM setelah diedit via IPC',
      },
    });
    assert.equal(ramPatch.ok, true);
    assert.equal(ramPatch.data.updatedMessage.content, 'Konteks RAM setelah diedit via IPC');
    assert.equal(ramPatch.data.messages[1].content, 'Konteks RAM setelah diedit via IPC');
  } finally {
    await ipcServer.stop().catch(() => {});
    clearChannelHistory();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
