import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../../src/utils/fileLock.js';
import { computeSha256 } from '../../src/utils/jsonStore.js';
import {
  normalizeMemberRole,
  parseMemoryMarkdown,
  VALID_MEMORY_CATEGORIES,
  VALID_PROFILE_ROLES,
} from '../../src/utils/memory.js';
import {
  DEFAULT_MAX_BODY_BYTES,
  LARGE_MAX_BODY_BYTES,
  readJsonBody,
  sendJsonError,
  sendJsonOk,
} from '../utils/http.js';
import { syncRuntimeConfigFromEnv } from '../config.js';

export { syncRuntimeConfigFromEnv };

const SNOWFLAKE_RE = /^\d{17,20}$/;

async function writeFileAtomic(targetPath, content, mode = 0o644) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  );
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode });
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

export function createConfigRoutes({
  runtimeConfig,
  memoryStore,
  permissionsStore,
  settingsStore,
  backupService,
  envService,
  auditService,
}) {
  // === PROMPT ===
  async function handleGetPrompt(req, res) {
    const promptPath = path.resolve(runtimeConfig.promptFile);
    let content = '';
    let exists = false;
    let sizeBytes = 0;
    let updatedAt = null;

    try {
      const [raw, stat] = await Promise.all([
        fs.readFile(promptPath, 'utf8'),
        fs.stat(promptPath),
      ]);
      exists = true;
      content = raw;
      sizeBytes = stat.size;
      updatedAt = new Date(stat.mtimeMs).toISOString();
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    return sendJsonOk(res, {
      exists,
      source: exists && content.trim() ? 'file' : 'fallback',
      content,
      fallbackPrompt: runtimeConfig.systemPrompt,
      sha256: computeSha256(content),
      sizeBytes,
      updatedAt,
    });
  }

  async function handlePutPrompt(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: LARGE_MAX_BODY_BYTES });
    if (typeof body.content !== 'string') {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Field content harus berupa string.', {
        field: 'content',
      });
    }
    if (/\0/.test(body.content)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Isi prompt tidak boleh mengandung karakter null byte.',
        { field: 'content' }
      );
    }

    const promptPath = path.resolve(runtimeConfig.promptFile);
    const expectedHash = body.expectedHash ?? null;

    const result = await withFileLock(promptPath, async () => {
      let currentContent = null;
      let currentUpdatedAt = null;
      try {
        const [raw, stat] = await Promise.all([
          fs.readFile(promptPath, 'utf8'),
          fs.stat(promptPath),
        ]);
        currentContent = raw;
        currentUpdatedAt = new Date(stat.mtimeMs).toISOString();
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }

      const currentHash = computeSha256(currentContent ?? '');
      if (
        expectedHash !== undefined &&
        expectedHash !== null &&
        expectedHash !== '' &&
        expectedHash !== currentHash
      ) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT_MODIFIED',
          message: 'File prompt.md telah diubah di disk sejak terakhir kali dimuat.',
          details: {
            currentHash,
            serverUpdatedAt: currentUpdatedAt,
          },
        };
      }

      let backupId = null;
      if (currentContent !== null && currentContent !== body.content) {
        backupId = await backupService.createSnapshot('prompt', currentContent);
      }

      await writeFileAtomic(promptPath, body.content, 0o644);
      const stat = await fs.stat(promptPath);
      return {
        ok: true,
        data: {
          sha256: computeSha256(body.content),
          sizeBytes: stat.size,
          updatedAt: new Date(stat.mtimeMs).toISOString(),
          backupId,
        },
      };
    });

    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'prompt.update',
        target: 'prompt.md',
        status: 'ok',
        details: { sizeBytes: result.data.sizeBytes, backupId: result.data.backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  // === MEMORY ===
  async function syncMaxMemoryEntries() {
    const loadedSettings = await settingsStore.load().catch(() => null);
    const maxEntries = loadedSettings?.settings?.memory?.maxEntries || runtimeConfig.maxMemoryEntries;
    memoryStore.setMaxEntries(maxEntries);
    return maxEntries;
  }

  async function handleGetMemory(req, res, { url }) {
    const maxEntries = await syncMaxMemoryEntries();
    const data = await memoryStore.sync();

    const guildIdFilter = (url.searchParams.get('guildId') || '').trim();
    const categoryFilter = (url.searchParams.get('category') || '').trim().toLowerCase();
    const roleFilter = (url.searchParams.get('role') || '').trim().toLowerCase();
    const qFilter = (url.searchParams.get('q') || '').trim().toLowerCase();

    const annotatedProfiles = (data.memberProfiles || []).map((p) => ({
      ...p,
      isEnvSuperAdmin: runtimeConfig.botAdminUserIds.has(String(p.user_id)),
    }));

    const filteredProfiles = annotatedProfiles.filter((p) => {
      if (roleFilter && p.role !== normalizeMemberRole(roleFilter)) return false;
      if (qFilter) {
        const hay = [p.user_id, p.role, p.calling_user, p.gender, p.character_user_id]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(qFilter)) return false;
      }
      return true;
    });

    const filteredEntries = (data.entries || []).filter((e) => {
      if (guildIdFilter && e.guildId !== guildIdFilter) return false;
      if (categoryFilter && e.category !== categoryFilter) return false;
      if (qFilter) {
        const hay = [e.id, e.guildId, e.category, e.userId, e.content, e.createdBy]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(qFilter)) return false;
      }
      return true;
    });

    return sendJsonOk(res, {
      syncStatus: {
        status: 'synced',
        mdSha256: data.source?.mdSha256 || null,
        syncedAt: data.source?.syncedAt || null,
      },
      counts: {
        profiles: annotatedProfiles.length,
        entries: (data.entries || []).length,
        maxEntries,
      },
      profiles: filteredProfiles,
      entries: filteredEntries,
    });
  }

  async function snapshotMemoryBeforeMutation() {
    return fs.readFile(runtimeConfig.memoryMdFile, 'utf8').catch(() => null);
  }

  async function finalizeMemoryBackup(prevMd) {
    if (prevMd === null) return null;
    const nextMd = await fs.readFile(runtimeConfig.memoryMdFile, 'utf8').catch(() => null);
    if (nextMd !== null && prevMd !== nextMd) {
      return backupService.createSnapshot('memory', prevMd);
    }
    return null;
  }

  async function handlePutMemoryProfile(req, res, { session, params }) {
    const userId = String(params.userId || '').trim();
    if (!SNOWFLAKE_RE.test(userId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'userId harus berupa ID Discord 17-20 digit.',
        { field: 'userId' }
      );
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const isEnvSuperAdmin = runtimeConfig.botAdminUserIds.has(userId);

    if (body.role !== undefined && body.role !== null && String(body.role).trim() !== '') {
      const requestedRole = String(body.role).trim().toLowerCase();
      if (!VALID_PROFILE_ROLES.has(requestedRole)) {
        return sendJsonError(
          res,
          400,
          'VALIDATION_ERROR',
          'Role profil harus salah satu dari super_admin, discord_admin, atau member.',
          { field: 'role' }
        );
      }
      if (isEnvSuperAdmin && requestedRole !== 'super_admin') {
        return sendJsonError(
          res,
          403,
          'PROTECTED_SUPER_ADMIN',
          'Profil user yang terdaftar di BOT_ADMIN_USER_IDS wajib tetap berstatus super_admin.',
          { userId, isEnvSuperAdmin: true }
        );
      }
    }

    await syncMaxMemoryEntries();
    const prevMd = await snapshotMemoryBeforeMutation();

    const saveRes = await memoryStore.saveMemberProfile({
      userId,
      role: isEnvSuperAdmin ? 'super_admin' : body.role,
      callingUser: body.calling_user,
      gender: body.gender,
      characterUserId: body.character_user_id,
      invokerId: session.sub || 'panel',
      invokerRole: 'super_admin',
    });

    if (!saveRes.ok) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', saveRes.error, { userId });
    }

    const backupId = await finalizeMemoryBackup(prevMd);

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'memory.profile_upsert',
        target: userId,
        status: 'ok',
        details: { action: saveRes.action, backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      action: saveRes.action,
      profile: {
        ...saveRes.profile,
        isEnvSuperAdmin,
      },
      backupId,
    });
  }

  async function handleDeleteMemoryProfile(req, res, { session, params }) {
    const userId = String(params.userId || '').trim();
    if (!SNOWFLAKE_RE.test(userId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'userId harus berupa ID Discord 17-20 digit.',
        { field: 'userId' }
      );
    }

    if (runtimeConfig.botAdminUserIds.has(userId)) {
      return sendJsonError(
        res,
        403,
        'PROTECTED_SUPER_ADMIN',
        'Profil Super Admin dari BOT_ADMIN_USER_IDS tidak boleh dihapus lewat panel.',
        { userId, isEnvSuperAdmin: true }
      );
    }

    const prevMd = await snapshotMemoryBeforeMutation();
    const delRes = await memoryStore.deleteMemberProfile({
      userId,
      invokerRole: 'super_admin',
    });

    if (!delRes.ok) {
      const isNotFound = /tidak ditemukan/i.test(delRes.error || '');
      return sendJsonError(
        res,
        isNotFound ? 404 : 400,
        isNotFound ? 'PROFILE_NOT_FOUND' : 'VALIDATION_ERROR',
        delRes.error,
        { userId }
      );
    }

    const backupId = await finalizeMemoryBackup(prevMd);

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'memory.profile_delete',
        target: userId,
        status: 'ok',
        details: { backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      deletedProfile: delRes.deleted_profile,
      backupId,
    });
  }

  async function handleCreateMemoryEntry(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const guildId =
      body.guildId !== undefined && body.guildId !== null && String(body.guildId).trim() !== ''
        ? String(body.guildId).trim()
        : 'global';

    if (guildId !== 'global' && !SNOWFLAKE_RE.test(guildId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'guildId harus "global" atau ID server Discord 17-20 digit.',
        { field: 'guildId' }
      );
    }

    const category = body.category ? String(body.category).trim().toLowerCase() : 'general';
    if (!VALID_MEMORY_CATEGORIES.has(category)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'category harus salah satu dari member, rule, event, fact, atau general.',
        { field: 'category' }
      );
    }

    const userId =
      body.userId !== undefined && body.userId !== null && String(body.userId).trim() !== ''
        ? String(body.userId).trim()
        : null;
    if (userId && !SNOWFLAKE_RE.test(userId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'userId harus berupa ID Discord 17-20 digit.',
        { field: 'userId' }
      );
    }

    if (typeof body.content !== 'string' || !body.content.trim()) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Isi catatan memori (content) tidak boleh kosong.',
        { field: 'content' }
      );
    }

    await syncMaxMemoryEntries();
    const prevMd = await snapshotMemoryBeforeMutation();

    const saveRes = await memoryStore.saveMemory({
      guildId,
      category,
      userId,
      content: body.content,
      invokerId: session.sub || 'panel',
      invokerName: 'panel_admin',
      invokerRole: 'super_admin',
      isSuperAdmin: true,
    });

    if (!saveRes.ok) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', saveRes.error);
    }

    const backupId = await finalizeMemoryBackup(prevMd);

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'memory.entry_create',
        target: saveRes.entry.id,
        status: 'ok',
        details: { guildId, category, backupId },
      })
      .catch(() => {});

    return sendJsonOk(
      res,
      {
        action: saveRes.action,
        entry: saveRes.entry,
        backupId,
      },
      201
    );
  }

  async function handleUpdateMemoryEntry(req, res, { session, params }) {
    const id = String(params.id || '').trim();
    if (!id) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'ID catatan memori wajib diisi.');
    }

    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const allEntries = await memoryStore.listMemories();
    const existing = allEntries.find((e) => e.id === id);
    if (!existing) {
      return sendJsonError(res, 404, 'ENTRY_NOT_FOUND', `Catatan memori "${id}" tidak ditemukan.`, {
        id,
      });
    }

    const guildId =
      body.guildId !== undefined && body.guildId !== null && String(body.guildId).trim() !== ''
        ? String(body.guildId).trim()
        : existing.guildId;

    if (guildId !== 'global' && !SNOWFLAKE_RE.test(guildId)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'guildId harus "global" atau ID server Discord 17-20 digit.',
        { field: 'guildId' }
      );
    }

    const category =
      body.category !== undefined && body.category !== null && String(body.category).trim() !== ''
        ? String(body.category).trim().toLowerCase()
        : existing.category;

    if (!VALID_MEMORY_CATEGORIES.has(category)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'category harus salah satu dari member, rule, event, fact, atau general.',
        { field: 'category' }
      );
    }

    let userId = existing.userId;
    if (body.userId !== undefined) {
      const cleaned = body.userId ? String(body.userId).trim() : null;
      if (cleaned && !SNOWFLAKE_RE.test(cleaned)) {
        return sendJsonError(
          res,
          400,
          'VALIDATION_ERROR',
          'userId harus berupa ID Discord 17-20 digit.',
          { field: 'userId' }
        );
      }
      userId = cleaned;
    }

    const content = body.content !== undefined ? body.content : existing.content;
    if (typeof content !== 'string' || !content.trim()) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Isi catatan memori (content) tidak boleh kosong.',
        { field: 'content' }
      );
    }

    await syncMaxMemoryEntries();
    const prevMd = await snapshotMemoryBeforeMutation();

    const saveRes = await memoryStore.saveMemory({
      id,
      guildId,
      category,
      userId,
      content,
      invokerId: session.sub || 'panel',
      invokerName: 'panel_admin',
      invokerRole: 'super_admin',
      isSuperAdmin: true,
    });

    if (!saveRes.ok) {
      const isNotFound = /tidak ditemukan/i.test(saveRes.error || '');
      return sendJsonError(
        res,
        isNotFound ? 404 : 400,
        isNotFound ? 'ENTRY_NOT_FOUND' : 'VALIDATION_ERROR',
        saveRes.error,
        { id }
      );
    }

    const backupId = await finalizeMemoryBackup(prevMd);

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'memory.entry_update',
        target: id,
        status: 'ok',
        details: { backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      action: saveRes.action,
      entry: saveRes.entry,
      backupId,
    });
  }

  async function handleDeleteMemoryEntry(req, res, { session, params }) {
    const id = String(params.id || '').trim();
    if (!id) {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'ID catatan memori wajib diisi.');
    }

    const prevMd = await snapshotMemoryBeforeMutation();
    const delRes = await memoryStore.deleteMemory({
      id,
      invokerRole: 'super_admin',
      isSuperAdmin: true,
    });

    if (!delRes.ok) {
      const isNotFound = /tidak ditemukan/i.test(delRes.error || '');
      return sendJsonError(
        res,
        isNotFound ? 404 : 400,
        isNotFound ? 'ENTRY_NOT_FOUND' : 'VALIDATION_ERROR',
        delRes.error,
        { id }
      );
    }

    const backupId = await finalizeMemoryBackup(prevMd);

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'memory.entry_delete',
        target: id,
        status: 'ok',
        details: { backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      deleted: delRes.deleted,
      backupId,
    });
  }

  async function handleGetMemoryRaw(req, res) {
    await syncMaxMemoryEntries();
    await memoryStore.sync();

    const mdPath = path.resolve(runtimeConfig.memoryMdFile);
    const [raw, stat] = await Promise.all([fs.readFile(mdPath, 'utf8'), fs.stat(mdPath)]);
    const parsed = parseMemoryMarkdown(raw);

    return sendJsonOk(res, {
      content: raw,
      sha256: computeSha256(raw),
      sizeBytes: stat.size,
      updatedAt: new Date(stat.mtimeMs).toISOString(),
      parsePreview: {
        profileCount: parsed.memberProfiles.length,
        entryCount: parsed.entries.length,
      },
    });
  }

  async function handlePutMemoryRaw(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: LARGE_MAX_BODY_BYTES });
    if (typeof body.content !== 'string') {
      return sendJsonError(res, 400, 'VALIDATION_ERROR', 'Field content harus berupa string.', {
        field: 'content',
      });
    }
    if (/\0/.test(body.content)) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Isi memory.md tidak boleh mengandung karakter null byte.',
        { field: 'content' }
      );
    }

    await syncMaxMemoryEntries();
    const mdPath = path.resolve(runtimeConfig.memoryMdFile);
    const expectedHash = body.expectedHash ?? null;

    const writeRes = await withFileLock(mdPath, async () => {
      let currentContent = null;
      let currentUpdatedAt = null;
      try {
        const [raw, stat] = await Promise.all([fs.readFile(mdPath, 'utf8'), fs.stat(mdPath)]);
        currentContent = raw;
        currentUpdatedAt = new Date(stat.mtimeMs).toISOString();
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }

      const currentHash = computeSha256(currentContent ?? '');
      if (
        expectedHash !== undefined &&
        expectedHash !== null &&
        expectedHash !== '' &&
        expectedHash !== currentHash
      ) {
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT_MODIFIED',
          message: 'File memory.md telah berubah di disk sejak terakhir kali dimuat.',
          details: {
            currentHash,
            serverUpdatedAt: currentUpdatedAt,
          },
        };
      }

      let backupId = null;
      if (currentContent !== null && currentContent !== body.content) {
        backupId = await backupService.createSnapshot('memory', currentContent);
      }

      await writeFileAtomic(mdPath, body.content, 0o644);
      const stat = await fs.stat(mdPath);

      return {
        ok: true,
        backupId,
        sizeBytes: stat.size,
        updatedAt: new Date(stat.mtimeMs).toISOString(),
      };
    });

    if (!writeRes.ok) {
      return sendJsonError(res, writeRes.status, writeRes.code, writeRes.message, writeRes.details);
    }

    // Sinkronkan memory.md -> data/memory.json di luar withFileLock agar tidak deadlock
    const synced = await memoryStore.sync();

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'memory.raw_update',
        target: 'memory.md',
        status: 'ok',
        details: {
          profileCount: synced.memberProfiles.length,
          entryCount: synced.entries.length,
          backupId: writeRes.backupId,
        },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      sha256: computeSha256(body.content),
      sizeBytes: writeRes.sizeBytes,
      updatedAt: writeRes.updatedAt,
      profileCount: synced.memberProfiles.length,
      entryCount: synced.entries.length,
      backupId: writeRes.backupId,
    });
  }

  // === PERMISSIONS ===
  async function handleGetPermissions(req, res) {
    const loaded = await permissionsStore.load();
    return sendJsonOk(res, {
      sha256: loaded.sha256,
      updatedAt: loaded.updatedAt,
      catalog: permissionsStore.getCatalog(),
      policy: loaded.policy,
    });
  }

  async function handlePutPermissions(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const expectedHash = body.expectedHash ?? null;

    const mutationPayload = {};
    if (body.tools !== undefined) mutationPayload.tools = body.tools;
    if (body.controls !== undefined) mutationPayload.controls = body.controls;
    if (body.userOverrides !== undefined) mutationPayload.userOverrides = body.userOverrides;

    const prevLoaded = await permissionsStore.load();
    const prevRaw = await fs.readFile(permissionsStore.filePath, 'utf8').catch(() => null);

    const saveRes = await permissionsStore.savePermissions(mutationPayload, { expectedHash });
    if (!saveRes.ok) {
      const status =
        saveRes.code === 'CONFLICT_MODIFIED'
          ? 409
          : saveRes.code === 'GUARDRAIL_VIOLATION'
            ? 403
            : 400;
      return sendJsonError(
        res,
        status,
        saveRes.code || 'VALIDATION_ERROR',
        saveRes.error,
        saveRes.details || {}
      );
    }

    let backupId = null;
    if (prevRaw !== null && prevLoaded.sha256 !== saveRes.sha256) {
      backupId = await backupService.createSnapshot('permissions', prevRaw);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'permissions.update',
        target: 'permissions.json',
        status: 'ok',
        details: { backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      sha256: saveRes.sha256,
      updatedAt: saveRes.updatedAt,
      backupId,
      policy: saveRes.policy,
    });
  }

  async function handleResetPermissions(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const expectedHash = body.expectedHash ?? null;

    const prevLoaded = await permissionsStore.load();
    const prevRaw = await fs.readFile(permissionsStore.filePath, 'utf8').catch(() => null);

    const resetRes = await permissionsStore.resetPermissions({ expectedHash });
    if (!resetRes.ok) {
      const status = resetRes.code === 'CONFLICT_MODIFIED' ? 409 : 400;
      return sendJsonError(
        res,
        status,
        resetRes.code || 'VALIDATION_ERROR',
        resetRes.error,
        resetRes.details || {}
      );
    }

    let backupId = null;
    if (prevRaw !== null && prevLoaded.sha256 !== resetRes.sha256) {
      backupId = await backupService.createSnapshot('permissions', prevRaw);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'permissions.reset',
        target: 'permissions.json',
        status: 'ok',
        details: { backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      sha256: resetRes.sha256,
      updatedAt: resetRes.updatedAt,
      backupId,
      policy: resetRes.policy,
    });
  }

  // === SETTINGS ===
  async function handleGetSettings(req, res) {
    const loaded = await settingsStore.load();
    return sendJsonOk(res, {
      sha256: loaded.sha256,
      updatedAt: loaded.updatedAt,
      settings: loaded.settings,
      envDefaults: loaded.envDefaults,
    });
  }

  async function handlePutSettings(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const expectedHash = body.expectedHash ?? null;

    const patch = {};
    for (const section of ['chat', 'memory', 'media', 'confirmations', 'music']) {
      if (body[section] !== undefined) {
        patch[section] = body[section];
      }
    }

    const prevLoaded = await settingsStore.load();
    const prevRaw = await fs.readFile(settingsStore.filePath, 'utf8').catch(() => null);

    const saveRes = await settingsStore.saveSettings(patch, { expectedHash });
    if (!saveRes.ok) {
      const status = saveRes.code === 'CONFLICT_MODIFIED' ? 409 : 400;
      return sendJsonError(
        res,
        status,
        saveRes.code || 'VALIDATION_ERROR',
        saveRes.error,
        saveRes.details || {}
      );
    }

    if (saveRes.settings?.memory?.maxEntries) {
      memoryStore.setMaxEntries(saveRes.settings.memory.maxEntries);
    }

    let backupId = null;
    if (prevRaw !== null && prevLoaded.sha256 !== saveRes.sha256) {
      backupId = await backupService.createSnapshot('settings', prevRaw);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'settings.update',
        target: 'settings.json',
        status: 'ok',
        details: { backupId },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      sha256: saveRes.sha256,
      updatedAt: saveRes.updatedAt,
      backupId,
      settings: saveRes.settings,
    });
  }

  // === ENV ===
  async function handleGetEnv(req, res) {
    const state = await envService.getEnvState();
    return sendJsonOk(res, {
      sha256: state.sha256,
      updatedAt: state.updatedAt,
      items: state.items,
    });
  }

  async function handlePutEnv(req, res, { session }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    const result = await envService.updateEnv(body.updates, {
      expectedHash: body.expectedHash ?? null,
    });

    if (!result.ok) {
      return sendJsonError(
        res,
        result.status || 400,
        result.code || 'VALIDATION_ERROR',
        result.message,
        result.details || {}
      );
    }

    if (result.changedKeys?.length > 0) {
      if (typeof envService.readRawValues === 'function') {
        const rawEnv = await envService.readRawValues();
        syncRuntimeConfigFromEnv(runtimeConfig, rawEnv?.values);
      } else if (body.updates && typeof body.updates === 'object' && !Array.isArray(body.updates)) {
        const filteredUpdates = {};
        for (const [k, v] of Object.entries(body.updates)) {
          if (v !== null && v !== undefined) {
            filteredUpdates[k] = v;
          }
        }
        syncRuntimeConfigFromEnv(runtimeConfig, filteredUpdates);
      }
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'env.update',
        target: '.env',
        status: 'ok',
        details: {
          changedKeys: result.changedKeys,
          requiresBotRestart: result.requiresBotRestart,
          requiresPanelRestart: result.requiresPanelRestart,
          backupId: result.backupId,
        },
      })
      .catch(() => {});

    return sendJsonOk(res, {
      sha256: result.sha256,
      updatedAt: result.updatedAt,
      backupId: result.backupId,
      requiresBotRestart: result.requiresBotRestart,
      requiresPanelRestart: result.requiresPanelRestart,
      items: result.items,
    });
  }

  // === BACKUPS ===
  async function handleListBackups(req, res, { url }) {
    const target = url.searchParams.get('target');
    const result = await backupService.listBackups(target);
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, {
      target: result.target,
      backups: result.backups,
    });
  }

  async function handleGetBackupDetail(req, res, { params }) {
    const result = await backupService.getBackup(params.target, params.backupId);
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }
    return sendJsonOk(res, result.data);
  }

  async function handleRestoreBackup(req, res, { session, params }) {
    const body = await readJsonBody(req, { maxBytes: DEFAULT_MAX_BODY_BYTES });
    if (body.confirm !== true) {
      return sendJsonError(
        res,
        400,
        'VALIDATION_ERROR',
        'Restore backup membutuhkan konfirmasi { confirm: true }.',
        { field: 'confirm' }
      );
    }

    const result = await backupService.restoreBackup(params.target, params.backupId);
    if (!result.ok) {
      return sendJsonError(res, result.status, result.code, result.message, result.details);
    }

    await auditService
      .logEvent({
        actor: session.sub,
        action: 'backup.restore',
        target: `${params.target}/${params.backupId}`,
        status: 'ok',
        details: {
          safetyBackupId: result.data.safetyBackupId,
        },
      })
      .catch(() => {});

    return sendJsonOk(res, result.data);
  }

  return {
    handleGetPrompt,
    handlePutPrompt,
    handleGetMemory,
    handlePutMemoryProfile,
    handleDeleteMemoryProfile,
    handleCreateMemoryEntry,
    handleUpdateMemoryEntry,
    handleDeleteMemoryEntry,
    handleGetMemoryRaw,
    handlePutMemoryRaw,
    handleGetPermissions,
    handlePutPermissions,
    handleResetPermissions,
    handleGetSettings,
    handlePutSettings,
    handleGetEnv,
    handlePutEnv,
    handleListBackups,
    handleGetBackupDetail,
    handleRestoreBackup,
  };
}
