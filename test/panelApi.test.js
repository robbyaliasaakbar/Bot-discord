import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ChannelType, Collection, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import {
  clearChannelHistory,
  getChannelHistoriesSnapshot,
  getHistoryStats,
  recordConfirmationOutcome,
  updateChannelHistoryMessage,
} from '../src/ai.js';
import { createBotIpcServer } from '../src/ipc/botIpcServer.js';
import { playMusicInGuild, stopAllMusic } from '../src/music/player.js';
import { clearAllImageCooldowns } from '../src/tools/imageCooldown.js';
import { generateTotpCode, hashPassword } from '../panel/middleware/auth.js';
import { createPanelServer } from '../panel/server.js';

const execFileAsync = promisify(execFile);

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  capture(res) {
    const rawList =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')]
          : [];
    for (const raw of rawList) {
      const firstPart = String(raw || '').split(';')[0];
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (!val || /Max-Age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
    return rawList;
  }

  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function apiRequest(baseUrl, pathname, { method = 'GET', body, headers = {}, jar } = {}) {
  const reqHeaders = { ...headers };
  if (jar) {
    const cookieStr = jar.header();
    if (cookieStr && !reqHeaders.Cookie) {
      reqHeaders.Cookie = cookieStr;
    }
  }
  let payload;
  if (body !== undefined) {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    if (!reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
  }

  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });

  const setCookies = jar ? jar.capture(res) : [];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { res, status: res.status, headers: res.headers, setCookies, text, json };
}

function rawHttpGet(host, port, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: rawPath, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('Auth: origin guard, rate limit 429, TOTP, HttpOnly session, CSRF, logout, change-password, & CLI setPassword', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-auth-'));
  const adminId = '111111111111111111';
  const totpSecret = 'JBSWY3DPEHPK3PXP';
  const originSecret = 'super-secret-tunnel-header';
  const sessionSecret = 'a'.repeat(64);
  const initialPassword = 'PasswordAwal123!';
  const passwordHash = await hashPassword(initialPassword);

  // 1. Fail-closed AUTH_NOT_CONFIGURED jika password hash kosong
  const unconfiguredPanel = createPanelServer({
    config: {
      rootDir: tempDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: '',
      panelSessionSecret: '',
    },
    env: {},
  });

  try {
    const addr0 = await unconfiguredPanel.start();
    const res0 = await apiRequest(addr0.url, '/api/auth/login', {
      method: 'POST',
      body: { password: 'PasswordAwal123!' },
    });
    assert.equal(res0.status, 503);
    assert.equal(res0.json.error.code, 'AUTH_NOT_CONFIGURED');
  } finally {
    await unconfiguredPanel.stop();
  }

  // 2. Panel penuh dengan Origin Secret + TOTP + Rate Limit
  await fs.writeFile(
    path.join(tempDir, '.env'),
    `# Komentar Awal\nDISCORD_TOKEN=tok_test_value\nPANEL_PASSWORD_HASH=${passwordHash}\nPANEL_SESSION_SECRET=${sessionSecret}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: passwordHash,
      panelSessionSecret: sessionSecret,
      panelTotpSecret: totpSecret,
      panelRequireOriginSecret: true,
      panelOriginSecret: originSecret,
      botAdminUserIds: new Set([adminId]),
    },
    env: {},
  });

  try {
    const addr = await panel.start();
    const originHeaders = { 'X-Panel-Origin-Secret': originSecret };

    // Tanpa origin secret ditolak 403
    const noOrigin = await apiRequest(addr.url, '/api/auth/session');
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json.error.code, 'ORIGIN_FORBIDDEN');

    // Dengan origin secret -> session belum login, totpRequired true, oauth2Enabled false
    const sessBefore = await apiRequest(addr.url, '/api/auth/session', { headers: originHeaders });
    assert.equal(sessBefore.status, 200);
    assert.equal(sessBefore.json.data.authenticated, false);
    assert.equal(sessBefore.json.data.totpRequired, true);
    assert.equal(sessBefore.json.data.oauth2Enabled, false);

    // OAuth placeholder -> 501
    const oauthRes = await apiRequest(addr.url, '/api/auth/discord', { headers: originHeaders });
    assert.equal(oauthRes.status, 501);
    assert.equal(oauthRes.json.error.code, 'OAUTH_NOT_CONFIGURED');

    // Protected route tanpa cookie -> 401
    const unauthPrompt = await apiRequest(addr.url, '/api/prompt', { headers: originHeaders });
    assert.equal(unauthPrompt.status, 401);
    assert.equal(unauthPrompt.json.error.code, 'UNAUTHORIZED');

    // Rate limiter: 5 kali gagal -> 401, ke-6 -> 429 + Retry-After
    for (let i = 0; i < 5; i++) {
      const failRes = await apiRequest(addr.url, '/api/auth/login', {
        method: 'POST',
        headers: originHeaders,
        body: { password: 'SalahPassword123' },
      });
      assert.equal(failRes.status, 401);
    }
    const lockedRes = await apiRequest(addr.url, '/api/auth/login', {
      method: 'POST',
      headers: originHeaders,
      body: { password: initialPassword, totpCode: generateTotpCode(totpSecret) },
    });
    assert.equal(lockedRes.status, 429);
    assert.equal(lockedRes.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(lockedRes.headers.get('retry-after')) >= 1);
    assert.ok(lockedRes.json.error.details.retryAfterSeconds >= 1);

    // Uji dengan TOTP server terpisah tanpa kena rate-limit IP di atas (via x-forwarded-for + trustProxy)
    const panel2 = createPanelServer({
      config: {
        rootDir: tempDir,
        panelHost: '127.0.0.1',
        panelPort: 0,
        panelPasswordHash: passwordHash,
        panelSessionSecret: sessionSecret,
        panelTotpSecret: totpSecret,
        panelTrustProxy: true,
        botAdminUserIds: new Set([adminId]),
      },
      env: {},
    });

    const addr2 = await panel2.start();
    try {
      const jar = new CookieJar();

      // Password benar tapi tanpa TOTP -> 401 TOTP_REQUIRED
      const missingTotp = await apiRequest(addr2.url, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.10.2' },
        body: { password: initialPassword },
      });
      assert.equal(missingTotp.status, 401);
      assert.equal(missingTotp.json.error.code, 'TOTP_REQUIRED');

      // TOTP salah -> 401 INVALID_TOTP
      const wrongTotp = await apiRequest(addr2.url, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.10.2' },
        body: { password: initialPassword, totpCode: '000000' },
      });
      assert.equal(wrongTotp.status, 401);
      assert.equal(wrongTotp.json.error.code, 'INVALID_TOTP');

      // Login sukses dengan TOTP valid + trustProxy X-Forwarded-Proto: https -> Secure cookie
      const loginOk = await apiRequest(addr2.url, '/api/auth/login', {
        method: 'POST',
        headers: {
          'X-Forwarded-For': '10.10.10.2',
          'X-Forwarded-Proto': 'https',
        },
        body: { password: initialPassword, totpCode: generateTotpCode(totpSecret) },
        jar,
      });
      assert.equal(loginOk.status, 200);
      assert.equal(loginOk.json.ok, true);
      assert.equal(loginOk.json.data.authenticated, true);
      assert.ok(loginOk.json.data.csrfToken);
      assert.match(loginOk.setCookies[0], /HttpOnly/i);
      assert.match(loginOk.setCookies[0], /SameSite=Lax/i);
      assert.match(loginOk.setCookies[0], /;\s*Secure/i);

      const csrf1 = loginOk.json.data.csrfToken;
      const oldCookieHeader = jar.header();

      // Mutasi tanpa X-CSRF-Token -> 403 CSRF_INVALID
      const noCsrf = await apiRequest(addr2.url, '/api/prompt', {
        method: 'PUT',
        body: { content: 'Halo' },
        jar,
      });
      assert.equal(noCsrf.status, 403);
      assert.equal(noCsrf.json.error.code, 'CSRF_INVALID');

      // Mutasi dengan Origin berbeda -> 403 ORIGIN_FORBIDDEN
      const evilOrigin = await apiRequest(addr2.url, '/api/prompt', {
        method: 'PUT',
        headers: { 'X-CSRF-Token': csrf1, Origin: 'https://evil.example' },
        body: { content: 'Halo' },
        jar,
      });
      assert.equal(evilOrigin.status, 403);
      assert.equal(evilOrigin.json.error.code, 'ORIGIN_FORBIDDEN');

      // Change password -> rotasi csrfToken & cookie baru, cookie lama langsung di-revoke
      const newPassword = 'PasswordBaruSuper99!';
      const badCurPass = await apiRequest(addr2.url, '/api/auth/change-password', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf1 },
        body: { currentPassword: 'WrongCurrentPassword', newPassword },
        jar,
      });
      assert.equal(badCurPass.status, 401);

      const shortNewPass = await apiRequest(addr2.url, '/api/auth/change-password', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf1 },
        body: { currentPassword: initialPassword, newPassword: 'short' },
        jar,
      });
      assert.equal(shortNewPass.status, 400);

      const changeOk = await apiRequest(addr2.url, '/api/auth/change-password', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf1 },
        body: { currentPassword: initialPassword, newPassword },
        jar,
      });
      assert.equal(changeOk.status, 200);
      assert.equal(changeOk.json.data.changed, true);
      const csrf2 = changeOk.json.data.csrfToken;
      assert.notEqual(csrf2, csrf1);

      // Cookie lama sudah tidak berlaku
      const reuseOldCookie = await apiRequest(addr2.url, '/api/prompt', {
        headers: { Cookie: oldCookieHeader },
      });
      assert.equal(reuseOldCookie.status, 401);

      // Logout merevoke cookie baru
      const logoutRes = await apiRequest(addr2.url, '/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf2 },
        jar,
      });
      assert.equal(logoutRes.status, 200);
      assert.equal(logoutRes.json.data.loggedOut, true);

      // Login ulang memakai password baru berhasil
      const relogin = await apiRequest(addr2.url, '/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': '10.10.10.3' },
        body: { password: newPassword, totpCode: generateTotpCode(totpSecret) },
        jar,
      });
      assert.equal(relogin.status, 200);
      assert.equal(relogin.json.data.authenticated, true);
    } finally {
      await panel2.stop();
    }

    // Uji CLI setPassword.js dengan temp .env
    const cliEnvPath = path.join(tempDir, 'cli-test.env');
    const cliRes = await execFileAsync(
      process.execPath,
      ['panel/cli/setPassword.js', '--target', cliEnvPath, '--password', 'CliSecretPassword123!'],
      { cwd: process.cwd() }
    );
    assert.match(cliRes.stdout, /PANEL_PASSWORD_HASH/);
    assert.equal(cliRes.stdout.includes('CliSecretPassword123!'), false);
    assert.equal(cliRes.stdout.includes('scrypt:'), false);
    const cliStat = await fs.stat(cliEnvPath);
    assert.equal(cliStat.mode & 0o777, 0o600);
    const cliRaw = await fs.readFile(cliEnvPath, 'utf8');
    assert.match(cliRaw, /^PANEL_PASSWORD_HASH=scrypt:/m);
    assert.match(cliRaw, /^PANEL_SESSION_SECRET=[a-f0-9]{64}$/m);
  } finally {
    await panel.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Prompt, Memory, Permissions Guardrails, Settings, Env Masking, & Backups Restore', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-cfg-'));
  const adminId = '111111111111111111';
  const memberId = '222222222222222222';
  const guildId = '900000000000000001';
  const passwordHash = await hashPassword('PanelTestPass123!');
  const sessionSecret = 'b'.repeat(64);

  await fs.writeFile(
    path.join(tempDir, '.env'),
    [
      '# Konfigurasi Bot Test',
      'DISCORD_TOKEN=tok_bot_rahasia_123456',
      'OPENAI_BASE_URL=https://api.openai.com/v1',
      'OPENAI_API_KEY=sk-test-openai-secret-12345',
      'OPENAI_MODEL=gpt-4o-mini',
      'OPENAI_IMAGE_API_KEY=sk-test-img-secret-9999',
      `BOT_ADMIN_USER_IDS=${adminId}`,
      'PANEL_PORT=3100',
      `PANEL_PASSWORD_HASH=${passwordHash}`,
      `PANEL_SESSION_SECRET=${sessionSecret}`,
      '',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o600 }
  );

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: passwordHash,
      panelSessionSecret: sessionSecret,
      botAdminUserIds: new Set([adminId]),
      discordToken: 'tok_bot_rahasia_123456',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiApiKey: 'sk-test-openai-secret-12345',
      openaiModel: 'gpt-4o-mini',
    },
    env: {},
  });

  try {
    const addr = await panel.start();
    const jar = new CookieJar();
    const login = await apiRequest(addr.url, '/api/auth/login', {
      method: 'POST',
      body: { password: 'PanelTestPass123!' },
      jar,
    });
    assert.equal(login.status, 200);
    const csrfHeaders = { 'X-CSRF-Token': login.json.data.csrfToken };

    // === 1. PROMPT + 409 + 413 + BACKUP ===
    const promptInit = await apiRequest(addr.url, '/api/prompt', { jar });
    assert.equal(promptInit.status, 200);
    assert.equal(promptInit.json.data.exists, false);
    assert.equal(promptInit.json.data.source, 'fallback');

    const promptSave1 = await apiRequest(addr.url, '/api/prompt', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: '# Character\nAku Aisyah versi 1.', expectedHash: promptInit.json.data.sha256 },
      jar,
    });
    assert.equal(promptSave1.status, 200);

    const promptSave2 = await apiRequest(addr.url, '/api/prompt', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: '# Character\nAku Aisyah versi 2.', expectedHash: promptSave1.json.data.sha256 },
      jar,
    });
    assert.equal(promptSave2.status, 200);
    assert.ok(promptSave2.json.data.backupId);

    // 409 CONFLICT_MODIFIED
    const promptConflict = await apiRequest(addr.url, '/api/prompt', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: 'Konflik', expectedHash: promptSave1.json.data.sha256 },
      jar,
    });
    assert.equal(promptConflict.status, 409);
    assert.equal(promptConflict.json.error.code, 'CONFLICT_MODIFIED');
    assert.equal(promptConflict.json.error.details.currentHash, promptSave2.json.data.sha256);

    // 413 PAYLOAD_TOO_LARGE (> 512 KB)
    const oversizedPrompt = await apiRequest(addr.url, '/api/prompt', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: 'x'.repeat(520 * 1024) },
      jar,
    });
    assert.equal(oversizedPrompt.status, 413);
    assert.equal(oversizedPrompt.json.error.code, 'PAYLOAD_TOO_LARGE');

    // === 2. MEMORY + isEnvSuperAdmin + RAW 409 + JSON SYNC ===
    const putAdminProf = await apiRequest(addr.url, `/api/memory/profiles/${adminId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { calling_user: 'Mas Robby', gender: 'Laki laki', character_user_id: 'Pemilik bot' },
      jar,
    });
    assert.equal(putAdminProf.status, 200);
    assert.equal(putAdminProf.json.data.profile.isEnvSuperAdmin, true);
    assert.equal(putAdminProf.json.data.profile.role, 'super_admin');

    // Tidak boleh turunkan role env super admin atau menghapusnya
    const demoteAdmin = await apiRequest(addr.url, `/api/memory/profiles/${adminId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { role: 'member' },
      jar,
    });
    assert.equal(demoteAdmin.status, 403);
    assert.equal(demoteAdmin.json.error.code, 'PROTECTED_SUPER_ADMIN');

    const deleteAdmin = await apiRequest(addr.url, `/api/memory/profiles/${adminId}`, {
      method: 'DELETE',
      headers: csrfHeaders,
      jar,
    });
    assert.equal(deleteAdmin.status, 403);
    assert.equal(deleteAdmin.json.error.code, 'PROTECTED_SUPER_ADMIN');

    // CRUD profil member & catatan
    const putMemberProf = await apiRequest(addr.url, `/api/memory/profiles/${memberId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { calling_user: 'Budi', gender: 'Laki laki', character_user_id: 'Member aktif' },
      jar,
    });
    assert.equal(putMemberProf.status, 200);
    assert.equal(putMemberProf.json.data.profile.isEnvSuperAdmin, false);

    const createEntry = await apiRequest(addr.url, '/api/memory/entries', {
      method: 'POST',
      headers: csrfHeaders,
      body: { guildId, category: 'fact', userId: memberId, content: 'Budi suka kopi hitam' },
      jar,
    });
    assert.equal(createEntry.status, 201);
    const entryId = createEntry.json.data.entry.id;

    const updateEntry = await apiRequest(addr.url, `/api/memory/entries/${entryId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: 'Budi suka kopi tubruk' },
      jar,
    });
    assert.equal(updateEntry.status, 200);
    assert.equal(updateEntry.json.data.entry.guildId, guildId);
    assert.equal(updateEntry.json.data.entry.category, 'fact');

    const memList = await apiRequest(addr.url, `/api/memory?guildId=${guildId}&q=tubruk`, { jar });
    assert.equal(memList.status, 200);
    assert.equal(memList.json.data.entries.length, 1);

    // Raw memory editor + 409 + sync ke memory.json
    const rawMem = await apiRequest(addr.url, '/api/memory/raw', { jar });
    assert.equal(rawMem.status, 200);
    assert.equal(rawMem.json.data.parsePreview.profileCount, 2);
    assert.equal(rawMem.json.data.parsePreview.entryCount, 1);

    const badRawConflict = await apiRequest(addr.url, '/api/memory/raw', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: rawMem.json.data.content, expectedHash: '0'.repeat(64) },
      jar,
    });
    assert.equal(badRawConflict.status, 409);

    const updatedRawText = `${rawMem.json.data.content}\n- (category:general | lock:super_admin) Aturan baru dari raw editor\n`;
    const putRawOk = await apiRequest(addr.url, '/api/memory/raw', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { content: updatedRawText, expectedHash: rawMem.json.data.sha256 },
      jar,
    });
    assert.equal(putRawOk.status, 200);
    assert.equal(putRawOk.json.data.entryCount, 2);

    const syncedJson = JSON.parse(await fs.readFile(path.join(tempDir, 'data', 'memory.json'), 'utf8'));
    assert.equal(syncedJson.entries.length, 2);

    const delMember = await apiRequest(addr.url, `/api/memory/profiles/${memberId}`, {
      method: 'DELETE',
      headers: csrfHeaders,
      jar,
    });
    assert.equal(delMember.status, 200);

    const delEntry = await apiRequest(addr.url, `/api/memory/entries/${entryId}`, {
      method: 'DELETE',
      headers: csrfHeaders,
      jar,
    });
    assert.equal(delEntry.status, 200);

    // === 3. PERMISSIONS + 403 GUARDRAIL_VIOLATION + RESET ===
    const permGet = await apiRequest(addr.url, '/api/permissions', { jar });
    assert.equal(permGet.status, 200);
    assert.equal(permGet.json.data.catalog.toolsMeta.length, 37);

    const guardHighRisk = await apiRequest(addr.url, '/api/permissions', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { tools: { ban_member: { roles: { member: true } } } },
      jar,
    });
    assert.equal(guardHighRisk.status, 403);
    assert.equal(guardHighRisk.json.error.code, 'GUARDRAIL_VIOLATION');
    assert.deepEqual(guardHighRisk.json.error.details, { role: 'member', toolName: 'ban_member' });

    const guardSuperAdmin = await apiRequest(addr.url, '/api/permissions', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { tools: { play_music: { roles: { super_admin: false } } } },
      jar,
    });
    assert.equal(guardSuperAdmin.status, 403);
    assert.equal(guardSuperAdmin.json.error.code, 'GUARDRAIL_VIOLATION');
    assert.deepEqual(guardSuperAdmin.json.error.details, {
      role: 'super_admin',
      toolName: 'play_music',
    });

    const permUpdateOk = await apiRequest(addr.url, '/api/permissions', {
      method: 'PUT',
      headers: csrfHeaders,
      body: {
        tools: { generate_image: { roles: { member: false } } },
        expectedHash: permGet.json.data.sha256,
      },
      jar,
    });
    assert.equal(permUpdateOk.status, 200);
    assert.equal(permUpdateOk.json.data.policy.tools.generate_image.roles.member, false);

    const permReset = await apiRequest(addr.url, '/api/permissions/reset', {
      method: 'POST',
      headers: csrfHeaders,
      body: { expectedHash: permUpdateOk.json.data.sha256 },
      jar,
    });
    assert.equal(permReset.status, 200);
    assert.equal(permReset.json.data.policy.tools.generate_image.roles.member, true);

    // === 4. SETTINGS + VALIDASI RANGE + 409 ===
    const setGet = await apiRequest(addr.url, '/api/settings', { jar });
    assert.equal(setGet.status, 200);

    const badSet = await apiRequest(addr.url, '/api/settings', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { chat: { maxHistoryMessages: 999 } },
      jar,
    });
    assert.equal(badSet.status, 400);
    assert.equal(badSet.json.error.code, 'VALIDATION_ERROR');

    const goodSet = await apiRequest(addr.url, '/api/settings', {
      method: 'PUT',
      headers: csrfHeaders,
      body: {
        chat: {
          maxHistoryMessages: 20,
          allowedBotUserIds: ['777000000000000001'],
          botMaxConsecutiveReplies: 4,
        },
        expectedHash: setGet.json.data.sha256,
      },
      jar,
    });
    assert.equal(goodSet.status, 200);
    assert.equal(goodSet.json.data.settings.chat.maxHistoryMessages, 20);
    assert.deepEqual(goodSet.json.data.settings.chat.allowedBotUserIds, ['777000000000000001']);
    assert.equal(goodSet.json.data.settings.chat.botMaxConsecutiveReplies, 4);

    const conflictSet = await apiRequest(addr.url, '/api/settings', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { chat: { maxHistoryMessages: 12 }, expectedHash: setGet.json.data.sha256 },
      jar,
    });
    assert.equal(conflictSet.status, 409);

    // === 5. ENV MASKING, NULL KEEP, EMPTY OPTIONAL SECRET, REJECT ILLEGAL KEYS ===
    const envGet = await apiRequest(addr.url, '/api/env', { jar });
    assert.equal(envGet.status, 200);
    const itemsByKey = new Map(envGet.json.data.items.map((it) => [it.key, it]));
    assert.equal(itemsByKey.has('PANEL_PASSWORD_HASH'), false);
    assert.equal(itemsByKey.has('PANEL_SESSION_SECRET'), false);
    assert.equal(itemsByKey.get('DISCORD_TOKEN').isSecret, true);
    assert.equal(itemsByKey.get('DISCORD_TOKEN').isSet, true);
    assert.equal(itemsByKey.get('DISCORD_TOKEN').value, null);
    assert.equal(itemsByKey.get('DISCORD_TOKEN').maskedValue, '••••••••••••');
    assert.equal(itemsByKey.get('OPENAI_BASE_URL').value, 'https://api.openai.com/v1');

    // Tolak key ilegal NODE_OPTIONS & protected PANEL_SESSION_SECRET & newline injection
    const envBadKey = await apiRequest(addr.url, '/api/env', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { updates: { NODE_OPTIONS: '--inspect' } },
      jar,
    });
    assert.equal(envBadKey.status, 400);
    assert.equal(envBadKey.json.error.code, 'UNKNOWN_ENV_KEY');

    const envProtected = await apiRequest(addr.url, '/api/env', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { updates: { PANEL_SESSION_SECRET: 'evil' } },
      jar,
    });
    assert.equal(envProtected.status, 403);
    assert.equal(envProtected.json.error.code, 'PROTECTED_ENV_KEY');

    const envNewline = await apiRequest(addr.url, '/api/env', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { updates: { OPENAI_MODEL: 'gpt-4o\nEVIL=1' } },
      jar,
    });
    assert.equal(envNewline.status, 400);
    assert.equal(envNewline.json.error.code, 'INVALID_ENV_VALUE');

    // Tolak mengosongkan DISCORD_TOKEN
    const envEmptyRequired = await apiRequest(addr.url, '/api/env', {
      method: 'PUT',
      headers: csrfHeaders,
      body: { updates: { DISCORD_TOKEN: '' } },
      jar,
    });
    assert.equal(envEmptyRequired.status, 400);

    // Pertahankan DISCORD_TOKEN via null, kosongkan OPENAI_IMAGE_API_KEY via "", ubah OPENAI_MODEL, BOT_SYSTEM_PROMPT (# + spasi), & PANEL_PORT
    const envUpdateOk = await apiRequest(addr.url, '/api/env', {
      method: 'PUT',
      headers: csrfHeaders,
      body: {
        updates: {
          DISCORD_TOKEN: null,
          OPENAI_IMAGE_API_KEY: '',
          OPENAI_MODEL: 'gpt-4.1',
          BOT_SYSTEM_PROMPT: 'Halo #1 Aisyah',
          PANEL_PORT: '3200',
        },
        expectedHash: envGet.json.data.sha256,
      },
      jar,
    });
    assert.equal(envUpdateOk.status, 200);
    assert.equal(envUpdateOk.json.data.requiresBotRestart, true);
    assert.equal(envUpdateOk.json.data.requiresPanelRestart, true);
    const updatedMap = new Map(envUpdateOk.json.data.items.map((it) => [it.key, it]));
    assert.equal(updatedMap.get('OPENAI_IMAGE_API_KEY').isSet, false);
    assert.equal(updatedMap.get('OPENAI_IMAGE_API_KEY').maskedValue, '');
    assert.equal(updatedMap.get('DISCORD_TOKEN').isSet, true);
    assert.equal(updatedMap.get('BOT_SYSTEM_PROMPT').value, 'Halo #1 Aisyah');

    const envDisk = await fs.readFile(path.join(tempDir, '.env'), 'utf8');
    assert.match(envDisk, /# Konfigurasi Bot Test/);
    assert.match(envDisk, /DISCORD_TOKEN=tok_bot_rahasia_123456/);
    assert.match(envDisk, /OPENAI_IMAGE_API_KEY=\n/);
    assert.match(envDisk, /OPENAI_MODEL=gpt-4\.1/);
    assert.match(envDisk, /BOT_SYSTEM_PROMPT="Halo #1 Aisyah"/);

    // === 6. BACKUPS LIST, ENV MASKING, RESTORE (PROMPT/MEMORY/PERMISSIONS GUARDRAIL), & PATH TRAVERSAL ===
    const envBackups = await apiRequest(addr.url, '/api/backups?target=env', { jar });
    assert.equal(envBackups.status, 200);
    assert.ok(envBackups.json.data.backups.length >= 1);
    const envBackupId = envBackups.json.data.backups[0].id;

    const envBackupDetail = await apiRequest(addr.url, `/api/backups/env/${envBackupId}`, { jar });
    assert.equal(envBackupDetail.status, 200);
    assert.equal(envBackupDetail.json.data.masked, true);
    assert.equal(envBackupDetail.json.data.content.includes('tok_bot_rahasia_123456'), false);
    assert.equal(envBackupDetail.json.data.content.includes('sk-test-openai-secret-12345'), false);
    assert.equal(envBackupDetail.json.data.content.includes(sessionSecret), false);
    assert.match(envBackupDetail.json.data.content, /DISCORD_TOKEN=••••••••••••/);
    assert.match(envBackupDetail.json.data.content, /PANEL_SESSION_SECRET=••••••••••••/);

    // Restore prompt versi 1
    const promptBackups = await apiRequest(addr.url, '/api/backups?target=prompt', { jar });
    const promptBackupId = promptBackups.json.data.backups[0].id;
    const promptRestore = await apiRequest(
      addr.url,
      `/api/backups/prompt/${promptBackupId}/restore`,
      {
        method: 'POST',
        headers: csrfHeaders,
        body: { confirm: true },
        jar,
      }
    );
    assert.equal(promptRestore.status, 200);
    assert.ok(promptRestore.json.data.safetyBackupId);
    const promptRestoredDisk = await fs.readFile(path.join(tempDir, 'prompt.md'), 'utf8');
    assert.match(promptRestoredDisk, /versi 1/);

    // Restore memory lalu cek data/memory.json ikut tersinkron
    const memBackups = await apiRequest(addr.url, '/api/backups?target=memory', { jar });
    assert.ok(memBackups.json.data.backups.length >= 1);
    const oldestMemBackup = memBackups.json.data.backups[memBackups.json.data.backups.length - 1];
    const memRestore = await apiRequest(
      addr.url,
      `/api/backups/memory/${oldestMemBackup.id}/restore`,
      {
        method: 'POST',
        headers: csrfHeaders,
        body: { confirm: true },
        jar,
      }
    );
    assert.equal(memRestore.status, 200);
    assert.ok(memRestore.json.data.safetyBackupId);
    const restoredMemJson = JSON.parse(
      await fs.readFile(path.join(tempDir, 'data', 'memory.json'), 'utf8')
    );
    assert.equal(restoredMemJson.entries.some((e) => e.content === 'Aturan baru dari raw editor'), false);

    // Tampered permissions backup yang melanggar guardrail wajib ditolak 403 saat restore
    const tamperedBackupId = '20261128T010203000Z__deadbeef.bak';
    const permBackupDir = path.join(tempDir, 'data', 'backups', 'permissions');
    await fs.mkdir(permBackupDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(permBackupDir, tamperedBackupId),
      JSON.stringify({ tools: { ban_member: { roles: { member: true } } } }),
      'utf8'
    );
    const badPermRestore = await apiRequest(
      addr.url,
      `/api/backups/permissions/${tamperedBackupId}/restore`,
      {
        method: 'POST',
        headers: csrfHeaders,
        body: { confirm: true },
        jar,
      }
    );
    assert.equal(badPermRestore.status, 403);
    assert.equal(badPermRestore.json.error.code, 'GUARDRAIL_VIOLATION');

    // Retensi maksimal backup per target (uji membuat 22 versi prompt -> tersisa maks 20)
    for (let i = 1; i <= 22; i++) {
      await apiRequest(addr.url, '/api/prompt', {
        method: 'PUT',
        headers: csrfHeaders,
        body: { content: `Prompt versi retensi ${i}` },
        jar,
      });
    }
    const promptBackupsAfter = await apiRequest(addr.url, '/api/backups?target=prompt', { jar });
    assert.equal(promptBackupsAfter.json.data.backups.length, 20);

    // Path traversal pada backups ditolak
    const travBackup1 = await apiRequest(addr.url, '/api/backups/env/..%2f..%2f.env', { jar });
    assert.ok([400, 403, 404].includes(travBackup1.status));
    const travBackup2 = await apiRequest(addr.url, '/api/backups?target=../../etc', { jar });
    assert.equal(travBackup2.status, 400);
  } finally {
    await panel.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Static MIME types (.ttf/.otf/.js/.css), CSP, cache headers, & path traversal rejection', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-static-'));
  const publicDir = path.join(tempDir, 'public');
  const fontsDir = path.join(publicDir, 'assets', 'fonts');
  await fs.mkdir(fontsDir, { recursive: true });
  await fs.mkdir(path.join(publicDir, 'css'), { recursive: true });
  await fs.mkdir(path.join(publicDir, 'js'), { recursive: true });

  await fs.writeFile(path.join(publicDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
  await fs.writeFile(path.join(publicDir, 'css', 'app.css'), 'body { color: #282827; }');
  await fs.writeFile(path.join(publicDir, 'js', 'app.js'), 'export const ok = true;');
  await fs.writeFile(path.join(publicDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await fs.writeFile(path.join(fontsDir, 'supreme-regular.ttf'), Buffer.from([0, 1, 0, 0]));
  await fs.writeFile(path.join(fontsDir, 'lemonmilk-medium.otf'), Buffer.from('OTTO'));
  await fs.writeFile(path.join(tempDir, 'secret.txt'), 'RAHASIA');

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      publicDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
    },
    env: {},
  });

  try {
    const addr = await panel.start();

    const htmlRes = await fetch(`${addr.url}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(htmlRes.headers.get('cache-control'), 'no-cache');
    assert.match(htmlRes.headers.get('content-security-policy'), /font-src 'self'/);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');

    const jsRes = await fetch(`${addr.url}/js/app.js`);
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
    assert.equal(jsRes.headers.get('cache-control'), 'no-cache');

    const cssRes = await fetch(`${addr.url}/css/app.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get('content-type'), 'text/css; charset=utf-8');

    const ttfRes = await fetch(`${addr.url}/assets/fonts/supreme-regular.ttf`);
    assert.equal(ttfRes.status, 200);
    assert.equal(ttfRes.headers.get('content-type'), 'font/ttf');
    assert.equal(ttfRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');

    const otfRes = await fetch(`${addr.url}/assets/fonts/lemonmilk-medium.otf`);
    assert.equal(otfRes.status, 200);
    assert.equal(otfRes.headers.get('content-type'), 'font/otf');
    assert.equal(otfRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');

    const favRes = await fetch(`${addr.url}/favicon.ico`);
    assert.equal(favRes.status, 200);
    assert.equal(favRes.headers.get('content-type'), 'image/svg+xml');

    // Jika favicon.svg dihapus, /favicon.ico mengembalikan 204 No Content
    await fs.unlink(path.join(publicDir, 'favicon.svg'));
    const favEmpty = await fetch(`${addr.url}/favicon.ico`);
    assert.equal(favEmpty.status, 204);

    // Path traversal dengan encoded %2e%2e dan raw HTTP request
    const trav1 = await rawHttpGet(addr.host, addr.port, '/%2e%2e/secret.txt');
    assert.equal(trav1.status, 403);

    const trav2 = await rawHttpGet(addr.host, addr.port, '/assets/fonts/../../../secret.txt');
    assert.equal(trav2.status, 403);

    // Fetch langsung juga tidak boleh pernah mengakses file di luar publicDir
    const trav3 = await fetch(`${addr.url}/%2e%2e/secret.txt`);
    assert.ok([403, 404].includes(trav3.status));
  } finally {
    await panel.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Bot IPC offline fallback (503), IPC aktif (guilds/music/clear), audit log, & SSE /api/logs/stream dengan redaksi secret', async () => {
  stopAllMusic();
  clearAllImageCooldowns();

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-ipc-'));
  const socketPath = path.join(tempDir, 'data', 'runtime', 'bot-ipc.sock');
  const logsDir = path.join(tempDir, 'logs');
  await fs.mkdir(logsDir, { recursive: true });

  const passwordHash = await hashPassword('PanelIpcPass123!');
  const sessionSecret = 'c'.repeat(64);
  const guildId = '900000000000000001';
  const channelId = '700000000000000002';
  const memberId = '800000000000000001';

  await fs.writeFile(
    path.join(logsDir, 'bot-out.log'),
    '2026-11-28T10:00:00.000Z [Boot] Bot dimulai dengan key sk-proj-supersecretkey123456\n',
    'utf8'
  );

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      botIpcPath: socketPath,
      logsDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: passwordHash,
      panelSessionSecret: sessionSecret,
    },
    env: {},
  });

  let ipcServer = null;

  try {
    const addr = await panel.start();
    const jar = new CookieJar();
    const login = await apiRequest(addr.url, '/api/auth/login', {
      method: 'POST',
      body: { password: 'PanelIpcPass123!' },
      jar,
    });
    assert.equal(login.status, 200);
    const csrfHeaders = { 'X-CSRF-Token': login.json.data.csrfToken };

    // 1. Saat bot offline -> overview tetap 200 (bot.online: false), IPC route -> 503 BOT_OFFLINE
    const overviewOff = await apiRequest(addr.url, '/api/system/overview', { jar });
    assert.equal(overviewOff.status, 200);
    assert.equal(overviewOff.json.data.bot.online, false);

    const guildsOff = await apiRequest(addr.url, '/api/discord/guilds', { jar });
    assert.equal(guildsOff.status, 503);
    assert.equal(guildsOff.json.error.code, 'BOT_OFFLINE');

    // 2. Nyalakan mock Bot IPC server + sesi musik aktif
    const textChannel = { id: channelId, name: 'bot-chat', type: 0, parentId: null, rawPosition: 1, send: async () => {} };
    const voiceChannel = { id: '700000000000000001', name: 'Lounge', type: 2, parentId: null, rawPosition: 2, userLimit: 0, members: new Collection() };
    const member1 = {
      id: memberId,
      displayName: 'Mas Robby',
      user: { username: 'robby', globalName: 'Mas Robby', bot: false },
      roles: { highest: { name: 'Founder', position: 5 } },
      voice: { channelId: voiceChannel.id, channel: voiceChannel, fetch: async () => member1.voice },
    };
    const botMember = {
      id: '900000000000000099',
      permissions: { has: () => true },
      roles: { highest: { name: 'Aisyah', position: 10 } },
      voice: { channelId: null, channel: null, fetch: async () => botMember.voice },
    };
    const fakeGuild = {
      id: guildId,
      name: 'Server Live',
      memberCount: 10,
      ownerId: memberId,
      voiceAdapterCreator: () => ({}),
      channels: { fetch: async () => new Collection([[textChannel.id, textChannel], [voiceChannel.id, voiceChannel]]) },
      roles: { fetch: async () => new Collection([[guildId, { id: guildId, name: '@everyone', position: 0 }]]) },
      members: {
        me: botMember,
        cache: new Collection([[member1.id, member1]]),
        fetch: async (id) => (id === member1.id ? member1 : botMember),
      },
    };

    let activeConn = null;
    const fakePlayer = {
      state: { status: 'idle' },
      listeners: new Map(),
      on(e, fn) { this.listeners.set(e, fn); },
      play() { this.state.status = 'playing'; this.listeners.get('playing')?.(); },
      pause() { this.state.status = 'paused'; this.listeners.get('paused')?.(); },
      unpause() { this.state.status = 'playing'; this.listeners.get('playing')?.(); },
      stop() { this.state.status = 'idle'; this.listeners.get('idle')?.(); },
    };
    const fakeVoiceDeps = {
      AudioPlayerStatus: { Playing: 'playing', Paused: 'paused', Idle: 'idle' },
      NoSubscriberBehavior: { Pause: 'pause' },
      StreamType: { Raw: 'raw' },
      VoiceConnectionStatus: { Ready: 'ready', Disconnected: 'disconnected', Signalling: 'signalling', Connecting: 'connecting', Destroyed: 'destroyed' },
      createAudioPlayer: () => fakePlayer,
      getVoiceConnection: () => activeConn,
      joinVoiceChannel: ({ channelId: cid }) => {
        activeConn = { joinConfig: { channelId: cid }, state: { status: 'ready' }, on: () => {}, subscribe: () => {}, destroy: () => { activeConn = null; } };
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
      query: 'Lagu Panel Test',
      voiceDeps: fakeVoiceDeps,
      trackResolver: async () => [{
        title: 'Lagu Panel Test',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        durationSeconds: 120,
        durationText: '2:00',
        author: 'Aisyah Band',
        isLive: false,
        requestedById: memberId,
        requestedByName: 'Mas Robby',
      }],
      streamFactory: () => ({
        resource: { volume: { setVolume: () => {} }, playStream: { once: () => {} } },
        cleanup: () => {},
        getError: () => null,
      }),
    });

    let clearedChannel = null;
    ipcServer = createBotIpcServer({
      socketPath,
      client: {
        isReady: () => true,
        user: { id: botMember.id, tag: 'Aisyah#0001' },
        ws: { ping: 25 },
        guilds: { cache: new Collection([[guildId, fakeGuild]]) },
      },
      clearHistory: (cid) => {
        clearedChannel = cid;
        return { ok: true, clearedCount: 1, remainingChannels: 0 };
      },
    });
    await ipcServer.start();

    const overviewOn = await apiRequest(addr.url, '/api/system/overview', { jar });
    assert.equal(overviewOn.status, 200);
    assert.equal(overviewOn.json.data.bot.online, true);
    assert.equal(overviewOn.json.data.bot.tag, 'Aisyah#0001');
    assert.equal(overviewOn.json.data.musicActiveGuilds, 1);

    const guildsOn = await apiRequest(addr.url, '/api/discord/guilds', { jar });
    assert.equal(guildsOn.status, 200);
    assert.equal(guildsOn.json.data.guilds[0].name, 'Server Live');

    const resOn = await apiRequest(addr.url, `/api/discord/guilds/${guildId}/resources`, { jar });
    assert.equal(resOn.status, 200);
    assert.equal(resOn.json.data.channels.length, 2);

    const memOn = await apiRequest(addr.url, `/api/discord/guilds/${guildId}/members?q=robby`, { jar });
    assert.equal(memOn.status, 200);
    assert.equal(memOn.json.data.members[0].userId, memberId);

    const musicList = await apiRequest(addr.url, '/api/runtime/music', { jar });
    assert.equal(musicList.status, 200);
    assert.equal(musicList.json.data.sessions.length, 1);

    const musicVol = await apiRequest(addr.url, `/api/runtime/music/${guildId}/action`, {
      method: 'POST',
      headers: csrfHeaders,
      body: { action: 'set_volume', volume: 80 },
      jar,
    });
    assert.equal(musicVol.status, 200);
    assert.equal(musicVol.json.data.volume, 80);

    const clearHist = await apiRequest(addr.url, '/api/runtime/history/clear', {
      method: 'POST',
      headers: csrfHeaders,
      body: { channelId },
      jar,
    });
    assert.equal(clearHist.status, 200);
    assert.equal(clearedChannel, channelId);

    const clearCd = await apiRequest(addr.url, '/api/runtime/image-cooldown/clear', {
      method: 'POST',
      headers: csrfHeaders,
      body: {},
      jar,
    });
    assert.equal(clearCd.status, 200);

    // 3. Logs tail & redaksi secret
    const logsRes = await apiRequest(addr.url, '/api/logs?source=bot&type=out&lines=50', { jar });
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.json.data.lines.length, 1);
    assert.equal(logsRes.json.data.lines[0].line.includes('sk-proj-supersecretkey123456'), false);
    assert.match(logsRes.json.data.lines[0].line, /\[REDACTED_API_KEY\]/);

    // 4. SSE /api/logs/stream streaming + redaksi live
    const abortCtrl = new AbortController();
    const sseRes = await fetch(`${addr.url}/api/logs/stream?source=bot&type=out&tail=0`, {
      headers: { Cookie: jar.header() },
      signal: abortCtrl.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Tunggu ping awal dulu agar watcher aktif
    let sseBuffer = '';
    const firstChunk = await reader.read();
    sseBuffer += decoder.decode(firstChunk.value, { stream: true });
    assert.match(sseBuffer, /event: ping/);

    await fs.appendFile(
      path.join(logsDir, 'bot-out.log'),
      '2026-11-28T10:01:00.000Z [Live] Token DISCORD_TOKEN=secretTokenHere123456 terdeteksi\n',
      'utf8'
    );

    const deadline = Date.now() + 3000;
    while (!sseBuffer.includes('event: log') && Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise((r) => setTimeout(() => r({ timeout: true }), 1000)),
      ]);
      if (next?.timeout) continue;
      if (next?.done) break;
      if (next?.value) {
        sseBuffer += decoder.decode(next.value, { stream: true });
      }
    }

    abortCtrl.abort();
    assert.match(sseBuffer, /event: log/);
    assert.equal(sseBuffer.includes('secretTokenHere123456'), false);
    assert.match(sseBuffer, /DISCORD_TOKEN=\[REDACTED\]/);

    // 5. Audit log
    const auditRes = await apiRequest(addr.url, '/api/system/audit', { jar });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.json.data.entries.some((e) => e.action === 'runtime.music_action'));

    // 6. Local child driver start & stop bot (dengan skrip tiruan di tempDir)
    await ipcServer.stop();
    ipcServer = null;

    const fakeBotScript = path.join(tempDir, 'fake-bot.mjs');
    await fs.writeFile(
      fakeBotScript,
      'console.log("Fake bot started"); setInterval(() => {}, 1000);\n',
      'utf8'
    );
    panel.config.botScriptPath = fakeBotScript;

    const startBot = await apiRequest(addr.url, '/api/system/bot/start', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(startBot.status, 200);
    assert.equal(startBot.json.data.driver, 'local_child');
    assert.equal(startBot.json.data.status, 'started');
    assert.ok(startBot.json.data.pid > 0);

    const stopBot = await apiRequest(addr.url, '/api/system/bot/stop', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(stopBot.status, 200);
    assert.equal(stopBot.json.data.status, 'stopped');
  } finally {
    if (ipcServer) {
      await ipcServer.stop().catch(() => {});
    }
    await panel.stop();
    stopAllMusic();
    clearAllImageCooldowns();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Regresi .env runtime: PUT /api/env & restoreBackup sinkronkan runtimeConfig + env spawnFn startLocalChild', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-env-sync-'));
  const oldAdminId = '111111111111111111';
  const newAdminId = '222222222222222222';
  const passwordHash = await hashPassword('EnvSyncPass123!');
  const sessionSecret = 'd'.repeat(64);

  const trackedEnvKeys = [
    'DISCORD_TOKEN',
    'OPENAI_BASE_URL',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'OPENAI_IMAGE_API_KEY',
    'BOT_ADMIN_USER_IDS',
    'ALLOWED_CHANNEL_IDS',
  ];
  const savedProcessEnv = new Map();
  for (const key of trackedEnvKeys) {
    if (Object.prototype.hasOwnProperty.call(process.env, key)) {
      savedProcessEnv.set(key, process.env[key]);
    }
  }

  // Simulasikan process.env proses panel masih menyimpan nilai .env lama sejak startup awal
  process.env.DISCORD_TOKEN = 'tok_stale_startup_123456';
  process.env.OPENAI_BASE_URL = 'https://api.openai.com/v1';
  process.env.OPENAI_API_KEY = 'custom_stale_api_key_123';
  process.env.OPENAI_MODEL = 'gpt-stale-panel-startup';
  process.env.OPENAI_IMAGE_API_KEY = 'custom_initial_img_key_999';
  process.env.BOT_ADMIN_USER_IDS = oldAdminId;
  process.env.ALLOWED_CHANNEL_IDS = '777777777777777777';

  await fs.writeFile(
    path.join(tempDir, '.env'),
    [
      'DISCORD_TOKEN=tok_initial_123456',
      'OPENAI_BASE_URL=https://api.openai.com/v1',
      'OPENAI_API_KEY=custom_initial_api_key_123',
      'OPENAI_MODEL=gpt-4o-mini',
      'OPENAI_IMAGE_API_KEY=custom_initial_img_key_999',
      `BOT_ADMIN_USER_IDS=${oldAdminId}`,
      'ALLOWED_CHANNEL_IDS=777777777777777777',
      `PANEL_PASSWORD_HASH=${passwordHash}`,
      `PANEL_SESSION_SECRET=${sessionSecret}`,
      '',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o600 }
  );

  const logsDir = path.join(tempDir, 'logs');
  await fs.mkdir(logsDir, { recursive: true });

  const spawnCalls = [];
  let nextPid = 43210;
  const mockSpawnFn = (command, args, options) => {
    const child = new EventEmitter();
    child.pid = nextPid++;
    child.exitCode = null;
    child.killed = false;
    child.kill = () => {
      if (child.exitCode === null) {
        child.killed = true;
        child.exitCode = 0;
        queueMicrotask(() => child.emit('exit', 0, null));
      }
      return true;
    };
    spawnCalls.push({ command, args, options });
    return child;
  };

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      logsDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: passwordHash,
      panelSessionSecret: sessionSecret,
      botAdminUserIds: new Set([oldAdminId]),
      discordToken: 'tok_initial_123456',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiApiKey: 'custom_initial_api_key_123',
      openaiImageApiKey: 'custom_initial_img_key_999',
      openaiModel: 'gpt-4o-mini',
    },
    env: {},
    spawnFn: mockSpawnFn,
  });

  try {
    const addr = await panel.start();
    const jar = new CookieJar();
    const login = await apiRequest(addr.url, '/api/auth/login', {
      method: 'POST',
      body: { password: 'EnvSyncPass123!' },
      jar,
    });
    assert.equal(login.status, 200);
    const csrfHeaders = { 'X-CSRF-Token': login.json.data.csrfToken };

    // Buat dua profil di memory.md agar bisa dicek flag isEnvSuperAdmin pada GET /api/memory
    const pOld = await apiRequest(addr.url, `/api/memory/profiles/${oldAdminId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { calling_user: 'AdminLama', gender: 'Laki laki', character_user_id: 'Pemilik awal' },
      jar,
    });
    assert.equal(pOld.status, 200);

    const pNew = await apiRequest(addr.url, `/api/memory/profiles/${newAdminId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { calling_user: 'AdminBaru', gender: 'Laki laki', character_user_id: 'Calon pemilik' },
      jar,
    });
    assert.equal(pNew.status, 200);

    const memBefore = await apiRequest(addr.url, '/api/memory', { jar });
    assert.equal(memBefore.status, 200);
    const mapBefore = new Map(memBefore.json.data.profiles.map((p) => [p.user_id, p]));
    assert.equal(mapBefore.get(oldAdminId).isEnvSuperAdmin, true);
    assert.equal(mapBefore.get(newAdminId).isEnvSuperAdmin, false);

    // Ubah .env melalui PUT /api/env (termasuk rotasi secret & pengosongan key opsional)
    const envGet = await apiRequest(addr.url, '/api/env', { jar });
    const putEnv = await apiRequest(addr.url, '/api/env', {
      method: 'PUT',
      headers: csrfHeaders,
      body: {
        updates: {
          OPENAI_MODEL: 'gpt-4.1-fresh',
          BOT_ADMIN_USER_IDS: newAdminId,
          DISCORD_TOKEN: 'tok_rotated_654321',
          OPENAI_API_KEY: 'custom_rotated_api_key_456',
          OPENAI_IMAGE_API_KEY: '',
          ALLOWED_CHANNEL_IDS: '',
        },
        expectedHash: envGet.json.data.sha256,
      },
      jar,
    });
    assert.equal(putEnv.status, 200);
    assert.ok(putEnv.json.data.backupId);

    // 1. GET /api/memory langsung mencerminkan BOT_ADMIN_USER_IDS terbaru tanpa restart panel
    const memAfterPut = await apiRequest(addr.url, '/api/memory', { jar });
    assert.equal(memAfterPut.status, 200);
    const mapAfterPut = new Map(memAfterPut.json.data.profiles.map((p) => [p.user_id, p]));
    assert.equal(mapAfterPut.get(oldAdminId).isEnvSuperAdmin, false);
    assert.equal(mapAfterPut.get(newAdminId).isEnvSuperAdmin, true);

    // Guardrail memory profile langsung melindungi newAdminId & melepas oldAdminId
    const demoteNewAdmin = await apiRequest(addr.url, `/api/memory/profiles/${newAdminId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { role: 'member' },
      jar,
    });
    assert.equal(demoteNewAdmin.status, 403);
    assert.equal(demoteNewAdmin.json.error.code, 'PROTECTED_SUPER_ADMIN');

    const demoteOldAdmin = await apiRequest(addr.url, `/api/memory/profiles/${oldAdminId}`, {
      method: 'PUT',
      headers: csrfHeaders,
      body: { role: 'member' },
      jar,
    });
    assert.equal(demoteOldAdmin.status, 200);

    // 2. extraSecretsFn pada redaksi log langsung memakai secret terbaru di RAM panel
    await fs.writeFile(
      path.join(logsDir, 'bot-out.log'),
      '2026-11-28T11:00:00.000Z [LeakTest] key=custom_rotated_api_key_456 tok=tok_rotated_654321\n',
      'utf8'
    );
    const logsAfterPut = await apiRequest(addr.url, '/api/logs?source=bot&type=out&lines=10', { jar });
    assert.equal(logsAfterPut.status, 200);
    const logLine = logsAfterPut.json.data.lines[0].line;
    assert.equal(logLine.includes('custom_rotated_api_key_456'), false);
    assert.equal(logLine.includes('tok_rotated_654321'), false);
    assert.match(logLine, /key=\[REDACTED\] tok=\[REDACTED\]/);

    // 3. startLocalChild() meneruskan env baru dari .env ke spawnFn meski process.env menyimpan nilai lama
    const startRes = await apiRequest(addr.url, '/api/system/bot/start', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(startRes.status, 200);
    assert.equal(spawnCalls.length, 1);
    const envOnStart = spawnCalls[0].options.env;
    assert.equal(envOnStart.OPENAI_MODEL, 'gpt-4.1-fresh');
    assert.equal(envOnStart.BOT_ADMIN_USER_IDS, newAdminId);
    assert.equal(envOnStart.DISCORD_TOKEN, 'tok_rotated_654321');
    assert.equal(envOnStart.OPENAI_API_KEY, 'custom_rotated_api_key_456');
    assert.equal(envOnStart.OPENAI_IMAGE_API_KEY, undefined);
    assert.equal(envOnStart.ALLOWED_CHANNEL_IDS, undefined);

    // Simulasikan key ALLOWED_CHANNEL_IDS dihapus total dari .env lalu restart bot
    const currentEnvRaw = await fs.readFile(path.join(tempDir, '.env'), 'utf8');
    await fs.writeFile(
      path.join(tempDir, '.env'),
      currentEnvRaw.replace(/^ALLOWED_CHANNEL_IDS=.*\n?/m, ''),
      { encoding: 'utf8', mode: 0o600 }
    );

    const restartRes = await apiRequest(addr.url, '/api/system/bot/restart', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(restartRes.status, 200);
    assert.equal(spawnCalls.length, 2);
    assert.equal(spawnCalls[1].options.env.ALLOWED_CHANNEL_IDS, undefined);
    assert.equal(spawnCalls[1].options.env.OPENAI_MODEL, 'gpt-4.1-fresh');
    assert.equal(spawnCalls[1].options.env.BOT_ADMIN_USER_IDS, newAdminId);

    // 4. Restore backup .env mengembalikan runtimeConfig di RAM dan env spawnFn berikutnya
    const restoreRes = await apiRequest(
      addr.url,
      `/api/backups/env/${putEnv.json.data.backupId}/restore`,
      {
        method: 'POST',
        headers: csrfHeaders,
        body: { confirm: true },
        jar,
      }
    );
    assert.equal(restoreRes.status, 200);

    const memAfterRestore = await apiRequest(addr.url, '/api/memory', { jar });
    assert.equal(memAfterRestore.status, 200);
    const mapAfterRestore = new Map(memAfterRestore.json.data.profiles.map((p) => [p.user_id, p]));
    assert.equal(mapAfterRestore.get(oldAdminId).isEnvSuperAdmin, true);
    assert.equal(mapAfterRestore.get(newAdminId).isEnvSuperAdmin, false);
    assert.equal(panel.config.discordToken, 'tok_initial_123456');
    assert.equal(panel.config.openaiApiKey, 'custom_initial_api_key_123');
    assert.equal(panel.config.openaiImageApiKey, 'custom_initial_img_key_999');

    const restartAfterRestore = await apiRequest(addr.url, '/api/system/bot/restart', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(restartAfterRestore.status, 200);
    assert.equal(spawnCalls.length, 3);
    assert.equal(spawnCalls[2].options.env.OPENAI_MODEL, 'gpt-4o-mini');
    assert.equal(spawnCalls[2].options.env.BOT_ADMIN_USER_IDS, oldAdminId);
    assert.equal(spawnCalls[2].options.env.OPENAI_IMAGE_API_KEY, 'custom_initial_img_key_999');
  } finally {
    await panel.stop();
    for (const key of trackedEnvKeys) {
      if (savedProcessEnv.has(key)) {
        process.env[key] = savedProcessEnv.get(key);
      } else {
        delete process.env[key];
      }
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('PM2 restart memakai --update-env dengan env aktual & src/bootstrapEnv.js override env lama sebelum config.js', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-pm2-env-'));
  const passwordHash = await hashPassword('Pm2TestPass123!');
  const sessionSecret = 'e'.repeat(64);
  const savedModel = process.env.OPENAI_MODEL;

  process.env.OPENAI_MODEL = 'gpt-stale-pm2';

  await fs.writeFile(
    path.join(tempDir, '.env'),
    [
      'DISCORD_TOKEN=tok_pm2_123456',
      'OPENAI_BASE_URL=https://api.openai.com/v1',
      'OPENAI_API_KEY=sk-pm2-key-12345',
      'OPENAI_MODEL=gpt-4.1-pm2',
      'BOT_ADMIN_USER_IDS=333333333333333333',
      `PANEL_PASSWORD_HASH=${passwordHash}`,
      `PANEL_SESSION_SECRET=${sessionSecret}`,
      '',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o600 }
  );

  const pm2Calls = [];
  const mockExecFileFn = async (file, args, options) => {
    pm2Calls.push({ file, args, options });
    if (file === 'pm2' && args[0] === 'jlist') {
      return {
        stdout: JSON.stringify([
          {
            name: 'discord-ai-bot',
            pid: 55555,
            pm2_env: { status: 'online' },
            monit: { memory: 16 * 1024 * 1024 },
          },
        ]),
        stderr: '',
      };
    }
    return { stdout: '', stderr: '' };
  };

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: passwordHash,
      panelSessionSecret: sessionSecret,
    },
    env: {},
    execFileFn: mockExecFileFn,
  });

  try {
    const addr = await panel.start();
    const jar = new CookieJar();
    const login = await apiRequest(addr.url, '/api/auth/login', {
      method: 'POST',
      body: { password: 'Pm2TestPass123!' },
      jar,
    });
    assert.equal(login.status, 200);
    const csrfHeaders = { 'X-CSRF-Token': login.json.data.csrfToken };

    const restartRes = await apiRequest(addr.url, '/api/system/bot/restart', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(restartRes.status, 200);
    assert.equal(restartRes.json.data.driver, 'pm2');

    const restartCall = pm2Calls.find((c) => c.args[0] === 'restart');
    assert.ok(restartCall);
    assert.deepEqual(restartCall.args, ['restart', 'discord-ai-bot', '--update-env']);
    assert.equal(restartCall.options.env.OPENAI_MODEL, 'gpt-4.1-pm2');
    assert.equal(restartCall.options.env.BOT_ADMIN_USER_IDS, '333333333333333333');

    const startRes = await apiRequest(addr.url, '/api/system/bot/start', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(startRes.status, 200);
    const startCall = pm2Calls.find((c) => c.args[0] === 'start');
    assert.deepEqual(startCall.args, ['start', 'discord-ai-bot']);

    const stopRes = await apiRequest(addr.url, '/api/system/bot/stop', {
      method: 'POST',
      headers: csrfHeaders,
      body: { confirm: true },
      jar,
    });
    assert.equal(stopRes.status, 200);
    const stopCall = pm2Calls.find((c) => c.args[0] === 'stop');
    assert.deepEqual(stopCall.args, ['stop', 'discord-ai-bot']);

    // Verifikasi urutan evaluasi ESM src/bootstrapEnv.js -> src/config.js menimpa env lama dari disk
    const bootstrapUrl = pathToFileURL(path.resolve('src/bootstrapEnv.js')).href;
    const configUrl = pathToFileURL(path.resolve('src/config.js')).href;
    const childCheck = await execFileAsync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import ${JSON.stringify(bootstrapUrl)}; import { config } from ${JSON.stringify(configUrl)}; console.log(JSON.stringify({ model: config.openaiModel, admins: [...config.botAdminUserIds] }));`,
      ],
      {
        cwd: tempDir,
        env: {
          ...process.env,
          OPENAI_MODEL: 'gpt-stale-inherited',
          BOT_ADMIN_USER_IDS: '999999999999999999',
        },
      }
    );
    const parsedOut = JSON.parse(childCheck.stdout.trim());
    assert.equal(parsedOut.model, 'gpt-4.1-pm2');
    assert.deepEqual(parsedOut.admins, ['333333333333333333']);
  } finally {
    await panel.stop();
    if (savedModel !== undefined) {
      process.env.OPENAI_MODEL = savedModel;
    } else {
      delete process.env.OPENAI_MODEL;
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Discord Live Chat (messages GET/POST/PATCH/PUT/DELETE) & RAM Runtime History API + 503 offline + Audit Redaction', async () => {
  clearChannelHistory();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-panel-livechat-'));
  const socketPath = path.join(tempDir, 'data', 'runtime', 'bot-ipc.sock');
  const passwordHash = await hashPassword('LiveChatPass123!');
  const sessionSecret = 'f'.repeat(64);
  const guildId = '900000000000000001';
  const channelId = '730000000000000001';
  const botUserId = '900000000000000099';
  const memberId = '800000000000000001';

  const panel = createPanelServer({
    config: {
      rootDir: tempDir,
      botIpcPath: socketPath,
      panelHost: '127.0.0.1',
      panelPort: 0,
      panelPasswordHash: passwordHash,
      panelSessionSecret: sessionSecret,
      openaiApiKey: 'sk-livepanel-secret-987654321',
    },
    env: {},
  });

  let ipcServer = null;

  try {
    const addr = await panel.start();
    const jar = new CookieJar();

    // Unauthenticated ditolak 401
    const unauthMsgs = await apiRequest(addr.url, `/api/discord/channels/${channelId}/messages`);
    assert.equal(unauthMsgs.status, 401);
    const unauthHist = await apiRequest(addr.url, '/api/runtime/history');
    assert.equal(unauthHist.status, 401);

    const login = await apiRequest(addr.url, '/api/auth/login', {
      method: 'POST',
      body: { password: 'LiveChatPass123!' },
      jar,
    });
    assert.equal(login.status, 200);
    const csrfHeaders = { 'X-CSRF-Token': login.json.data.csrfToken };

    // Mutasi tanpa CSRF ditolak 403
    const noCsrfPost = await apiRequest(addr.url, `/api/discord/channels/${channelId}/messages`, {
      method: 'POST',
      body: { content: 'Halo' },
      jar,
    });
    assert.equal(noCsrfPost.status, 403);
    assert.equal(noCsrfPost.json.error.code, 'CSRF_INVALID');

    // 1. Saat bot offline -> semua endpoint baru mengembalikan 503 BOT_OFFLINE
    const msgsOff = await apiRequest(addr.url, `/api/discord/channels/${channelId}/messages`, { jar });
    assert.equal(msgsOff.status, 503);
    assert.equal(msgsOff.json.error.code, 'BOT_OFFLINE');

    const histOff = await apiRequest(addr.url, '/api/runtime/history', { jar });
    assert.equal(histOff.status, 503);
    assert.equal(histOff.json.error.code, 'BOT_OFFLINE');

    const sendOff = await apiRequest(addr.url, `/api/discord/channels/${channelId}/messages`, {
      method: 'POST',
      headers: csrfHeaders,
      body: { content: 'Halo offline' },
      jar,
    });
    assert.equal(sendOff.status, 503);
    assert.equal(sendOff.json.error.code, 'BOT_OFFLINE');

    const patchOff = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/100000000000000001`,
      {
        method: 'PATCH',
        headers: csrfHeaders,
        body: { content: 'Edit offline' },
        jar,
      }
    );
    assert.equal(patchOff.status, 503);
    assert.equal(patchOff.json.error.code, 'BOT_OFFLINE');

    const delOff = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/100000000000000001`,
      {
        method: 'DELETE',
        headers: csrfHeaders,
        jar,
      }
    );
    assert.equal(delOff.status, 503);
    assert.equal(delOff.json.error.code, 'BOT_OFFLINE');

    const histPatchOff = await apiRequest(addr.url, `/api/runtime/history/${channelId}/0`, {
      method: 'PATCH',
      headers: csrfHeaders,
      body: { content: 'RAM offline' },
      jar,
    });
    assert.equal(histPatchOff.status, 503);
    assert.equal(histPatchOff.json.error.code, 'BOT_OFFLINE');

    // 2. Nyalakan Bot IPC Server lengkap dengan mock channel + RAM channelHistories
    const messagesStore = new Map();
    const makeMessage = ({
      id,
      authorId,
      username,
      displayName,
      isBot = false,
      content,
      createdAt,
      reference = null,
    }) => {
      const m = {
        id,
        channelId,
        guildId,
        author: { id: authorId, username, globalName: displayName, bot: isBot },
        member: { displayName },
        content,
        cleanContent: content,
        createdAt,
        createdTimestamp: createdAt.getTime(),
        editedAt: null,
        editedTimestamp: null,
        reference,
        attachments: new Collection(),
        embeds: [],
        edit: async (payload) => {
          m.content = payload.content;
          m.cleanContent = payload.content;
          m.editedAt = new Date('2026-11-28T12:10:00.000Z');
          m.editedTimestamp = m.editedAt.getTime();
          return m;
        },
        delete: async () => {
          messagesStore.delete(m.id);
          return m;
        },
      };
      return m;
    };

    const userMsg = makeMessage({
      id: '110000000000000001',
      authorId: memberId,
      username: 'robby',
      displayName: 'Mas Robby',
      content: 'Pagi Aisyah!',
      createdAt: new Date('2026-11-28T12:00:00.000Z'),
    });
    const botMsg = makeMessage({
      id: '110000000000000002',
      authorId: botUserId,
      username: 'aisyah',
      displayName: 'Aisyah',
      isBot: true,
      content: 'Pagi juga Mas Robby!',
      createdAt: new Date('2026-11-28T12:01:00.000Z'),
      reference: { messageId: userMsg.id },
    });
    messagesStore.set(userMsg.id, userMsg);
    messagesStore.set(botMsg.id, botMsg);

    let seq = 3;
    const fakeGuild = {
      id: guildId,
      name: 'Server Panel Live',
      members: { me: { id: botUserId } },
    };
    const liveChannel = {
      id: channelId,
      name: 'live-chat',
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
        cache: new Collection([
          [userMsg.id, userMsg],
          [botMsg.id, botMsg],
        ]),
        fetch: async (arg) => {
          if (typeof arg === 'string') {
            return messagesStore.get(arg) || null;
          }
          const limit = arg?.limit ?? 40;
          const before = arg?.before || null;
          let ordered = [...messagesStore.values()].sort(
            (a, b) => b.createdTimestamp - a.createdTimestamp
          );
          if (before) {
            const pivot = messagesStore.get(before);
            if (pivot) ordered = ordered.filter((m) => m.createdTimestamp < pivot.createdTimestamp);
          }
          const slice = ordered.slice(0, limit);
          return new Collection(slice.map((m) => [m.id, m]));
        },
      },
      send: async (payload) => {
        const id = `11000000000000000${seq++}`;
        const created = makeMessage({
          id,
          authorId: botUserId,
          username: 'aisyah',
          displayName: 'Aisyah',
          isBot: true,
          content: payload.content,
          createdAt: new Date('2026-11-28T12:05:00.000Z'),
          reference: payload.reply?.messageReference
            ? { messageId: payload.reply.messageReference }
            : null,
        });
        messagesStore.set(id, created);
        liveChannel.messages.cache.set(id, created);
        return created;
      },
    };

    recordConfirmationOutcome(channelId, 'Yes', 'Konteks RAM initial');

    ipcServer = createBotIpcServer({
      socketPath,
      client: {
        isReady: () => true,
        user: { id: botUserId, username: 'Aisyah', tag: 'Aisyah#0001' },
        ws: { ping: 18 },
        guilds: { cache: new Collection([[guildId, fakeGuild]]) },
        channels: {
          cache: new Collection([[channelId, liveChannel]]),
          fetch: async (id) => (id === channelId ? liveChannel : null),
        },
      },
      clearHistory: clearChannelHistory,
      getHistoryStats,
      getHistoriesSnapshot: getChannelHistoriesSnapshot,
      updateHistoryMessage: updateChannelHistoryMessage,
    });
    await ipcServer.start();

    // GET messages
    const getMsgs = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages?limit=40`,
      { jar }
    );
    assert.equal(getMsgs.status, 200);
    assert.equal(getMsgs.json.data.messages.length, 2);
    assert.equal(getMsgs.json.data.messages[0].id, userMsg.id);
    assert.equal(getMsgs.json.data.messages[1].id, botMsg.id);
    assert.equal(getMsgs.json.data.messages[1].editable, true);
    assert.equal(getMsgs.json.data.messages[0].editable, false);

    // POST sendBotMessage (dengan secret di body untuk menguji redaksi audit!)
    const postMsg = await apiRequest(addr.url, `/api/discord/channels/${channelId}/messages`, {
      method: 'POST',
      headers: csrfHeaders,
      body: {
        content: 'Balasan panel (abaikan key sk-livepanel-secret-987654321)',
        replyToMessageId: userMsg.id,
      },
      jar,
    });
    assert.equal(postMsg.status, 201);
    const sentId = postMsg.json.data.message.id;
    assert.ok(sentId);
    assert.equal(postMsg.json.data.message.replyTo.id, userMsg.id);

    // Validasi bad replyToMessageId
    const badReply = await apiRequest(addr.url, `/api/discord/channels/${channelId}/messages`, {
      method: 'POST',
      headers: csrfHeaders,
      body: { content: 'Tes', replyToMessageId: 'not-snowflake' },
      jar,
    });
    assert.equal(badReply.status, 400);
    assert.equal(badReply.json.error.code, 'VALIDATION_ERROR');

    // PATCH editBotMessage (berhasil untuk pesan Aisyah)
    const patchMsg = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/${botMsg.id}`,
      {
        method: 'PATCH',
        headers: csrfHeaders,
        body: { content: 'Pagi juga Mas Robby! Sudah diedit lewat PATCH.' },
        jar,
      }
    );
    assert.equal(patchMsg.status, 200);
    assert.equal(
      patchMsg.json.data.message.content,
      'Pagi juga Mas Robby! Sudah diedit lewat PATCH.'
    );
    assert.ok(patchMsg.json.data.message.editedAt);

    // PUT alias editBotMessage
    const putMsg = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/${botMsg.id}`,
      {
        method: 'PUT',
        headers: csrfHeaders,
        body: { content: 'Diedit ulang lewat PUT alias.' },
        jar,
      }
    );
    assert.equal(putMsg.status, 200);
    assert.equal(putMsg.json.data.message.content, 'Diedit ulang lewat PUT alias.');

    // PATCH edit pesan member lain -> 403 ONLY_SELF_MESSAGE_EDITABLE
    const patchOther = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/${userMsg.id}`,
      {
        method: 'PATCH',
        headers: csrfHeaders,
        body: { content: 'Hack edit' },
        jar,
      }
    );
    assert.equal(patchOther.status, 403);
    assert.equal(patchOther.json.error.code, 'ONLY_SELF_MESSAGE_EDITABLE');

    // DELETE pesan member lain -> 403 ONLY_SELF_MESSAGE_DELETABLE
    const delOther = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/${userMsg.id}`,
      {
        method: 'DELETE',
        headers: csrfHeaders,
        jar,
      }
    );
    assert.equal(delOther.status, 403);
    assert.equal(delOther.json.error.code, 'ONLY_SELF_MESSAGE_DELETABLE');

    // DELETE pesan Aisyah -> 200
    const delSelf = await apiRequest(
      addr.url,
      `/api/discord/channels/${channelId}/messages/${sentId}`,
      {
        method: 'DELETE',
        headers: csrfHeaders,
        jar,
      }
    );
    assert.equal(delSelf.status, 200);
    assert.deepEqual(delSelf.json.data, {
      deleted: true,
      channelId,
      messageId: sentId,
    });

    // GET /api/runtime/history & PATCH /api/runtime/history/:channelId/:index
    const getRamAll = await apiRequest(addr.url, '/api/runtime/history', { jar });
    assert.equal(getRamAll.status, 200);
    assert.equal(getRamAll.json.data.channels.length, 1);
    assert.equal(getRamAll.json.data.channels[0].messages[1].content, 'Konteks RAM initial');

    const getRamFiltered = await apiRequest(
      addr.url,
      `/api/runtime/history?channelId=${channelId}`,
      { jar }
    );
    assert.equal(getRamFiltered.status, 200);
    assert.equal(getRamFiltered.json.data.channels.length, 1);

    const badIdx = await apiRequest(addr.url, `/api/runtime/history/${channelId}/abc`, {
      method: 'PATCH',
      headers: csrfHeaders,
      body: { content: 'Tes' },
      jar,
    });
    assert.equal(badIdx.status, 400);

    const patchRam = await apiRequest(addr.url, `/api/runtime/history/${channelId}/1`, {
      method: 'PATCH',
      headers: csrfHeaders,
      body: { content: 'Konteks RAM updated dari Panel' },
      jar,
    });
    assert.equal(patchRam.status, 200);
    assert.equal(patchRam.json.data.updatedMessage.content, 'Konteks RAM updated dari Panel');

    // Audit log mencatat mutasi + redaksi secret
    const auditRes = await apiRequest(addr.url, '/api/system/audit?limit=30', { jar });
    assert.equal(auditRes.status, 200);
    const entries = auditRes.json.data.entries;
    assert.ok(entries.some((e) => e.action === 'discord.message_send' && e.status === 'ok'));
    assert.ok(entries.some((e) => e.action === 'discord.message_edit' && e.status === 'ok'));
    assert.ok(entries.some((e) => e.action === 'discord.message_edit' && e.status === 'failed'));
    assert.ok(entries.some((e) => e.action === 'discord.message_delete' && e.status === 'ok'));
    assert.ok(entries.some((e) => e.action === 'runtime.history_update' && e.status === 'ok'));
    const rawAuditJson = JSON.stringify(entries);
    assert.equal(rawAuditJson.includes('sk-livepanel-secret-987654321'), false);
  } finally {
    if (ipcServer) {
      await ipcServer.stop().catch(() => {});
    }
    clearChannelHistory();
    await panel.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('panel/server.js tetap menyala saat dijalankan lewat PM2 fork container (pm_exec_path)', async () => {
  const { spawn } = await import('node:child_process');
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aisyah-pm2-entry-'));
  const runnerPath = path.join(tempDir, 'fake-pm2-container.mjs');
  const serverUrl = pathToFileURL(path.resolve('panel/server.js')).href;

  await fs.writeFile(
    path.join(tempDir, '.env'),
    ['PANEL_HOST=127.0.0.1', 'PANEL_PORT=0'].join('\n') + '\n',
    'utf8'
  );
  await fs.writeFile(
    runnerPath,
    `await import(${JSON.stringify(serverUrl)});\n`,
    'utf8'
  );

  let child = null;
  try {
    const startedUrl = await new Promise((resolve, reject) => {
      child = spawn(process.execPath, [runnerPath], {
        cwd: tempDir,
        env: {
          ...process.env,
          pm_id: '11',
          pm_exec_path: path.resolve('panel/server.js'),
          PANEL_HOST: '127.0.0.1',
          PANEL_PORT: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timeout menunggu panel PM2 entrypoint. stdout=${stdout} stderr=${stderr}`));
      }, 8000);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        const match = stdout.match(/aktif di (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Child PM2 container keluar lebih awal (${code}). stdout=${stdout} stderr=${stderr}`));
      });
    });

    const sessionRes = await fetch(`${startedUrl}/api/auth/session`);
    assert.equal(sessionRes.status, 200);
    const json = await sessionRes.json();
    assert.equal(json.ok, true);
    assert.equal(json.data.authenticated, false);
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
