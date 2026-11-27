import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createDefaultPermissions,
  validatePermissionsMutation,
} from '../../src/tools/permissionRegistry.js';
import { withFileLock } from '../../src/utils/fileLock.js';
import { computeSha256 } from '../../src/utils/jsonStore.js';
import { parseMemoryMarkdown } from '../../src/utils/memory.js';
import {
  createDefaultSettings,
  validateSettingsUpdate,
} from '../../src/utils/settings.js';
import { syncRuntimeConfigFromEnv } from '../config.js';
import { maskEnvText, parseEnvDocument } from './envService.js';

export const BACKUP_TARGETS = new Set(['prompt', 'memory', 'env', 'permissions', 'settings']);
export const BACKUP_ID_REGEX = /^[0-9TZ]+__[a-f0-9]{8}\.bak$/;

function formatBackupTimestamp(date = new Date()) {
  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  const ms = String(date.getUTCMilliseconds()).padStart(3, '0');
  return `${yyyy}${mm}${dd}T${hh}${min}${ss}${ms}Z`;
}

function parseTimestampFromBackupId(backupId, fallbackIso) {
  const match = String(backupId || '').match(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})?Z__/
  );
  if (!match) return fallbackIso;
  const [, yyyy, mm, dd, hh, min, ss, ms = '000'] = match;
  const iso = `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}.${ms}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallbackIso;
}

async function writeFileAtomicInDir(targetPath, content, mode = 0o644) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  );
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode });
    await fs.chmod(tempPath, mode).catch(() => {});
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

export function createBackupService({
  backupsDir,
  retention = 20,
  targetFiles = {},
  runtimeConfig = null,
  memoryStore = null,
  permissionsStore = null,
  settingsStore = null,
} = {}) {
  if (!backupsDir) {
    throw new Error('createBackupService membutuhkan backupsDir.');
  }

  const resolvedBackupsDir = path.resolve(String(backupsDir));
  const maxRetention = Math.max(1, Number(retention) || 20);

  function assertValidTarget(target) {
    const clean = String(target || '').trim();
    if (!BACKUP_TARGETS.has(clean)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_BACKUP_TARGET',
        message: `Target backup "${clean}" tidak dikenal.`,
        details: { target: clean },
      };
    }
    return { ok: true, target: clean };
  }

  function assertValidBackupId(backupId) {
    const clean = String(backupId || '').trim();
    if (!BACKUP_ID_REGEX.test(clean)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_BACKUP_ID',
        message: 'Format backupId tidak valid.',
        details: { backupId: clean },
      };
    }
    return { ok: true, backupId: clean };
  }

  function resolveTargetDir(target) {
    const targetDir = path.resolve(resolvedBackupsDir, target);
    const rel = path.relative(resolvedBackupsDir, targetDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Path direktori backup tidak valid.');
    }
    return targetDir;
  }

  function resolveBackupFilePath(target, backupId) {
    const targetDir = resolveTargetDir(target);
    const filePath = path.resolve(targetDir, backupId);
    const rel = path.relative(targetDir, filePath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel !== backupId) {
      throw new Error('Path file backup di luar direktori yang diizinkan.');
    }
    return { targetDir, filePath };
  }

  async function ensureSecureBackupDirs(target) {
    await fs.mkdir(resolvedBackupsDir, { recursive: true, mode: 0o700 });
    await fs.chmod(resolvedBackupsDir, 0o700).catch(() => {});
    const targetDir = resolveTargetDir(target);
    await fs.mkdir(targetDir, { recursive: true, mode: 0o700 });
    await fs.chmod(targetDir, 0o700).catch(() => {});
    return targetDir;
  }

  async function enforceRetentionUnlocked(targetDir) {
    const entries = await fs.readdir(targetDir, { withFileTypes: true }).catch(() => []);
    const backupFiles = entries
      .filter((entry) => entry.isFile() && BACKUP_ID_REGEX.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();

    if (backupFiles.length <= maxRetention) return;
    const toDelete = backupFiles.slice(maxRetention);
    await Promise.all(
      toDelete.map((name) => fs.unlink(path.join(targetDir, name)).catch(() => {}))
    );
  }

  async function createSnapshot(target, content, { deduplicateLatest = true } = {}) {
    const check = assertValidTarget(target);
    if (!check.ok) {
      throw new Error(check.message);
    }

    if (typeof content !== 'string') {
      return null;
    }

    const lockTarget = path.join(resolvedBackupsDir, `.${target}-snapshots`);
    return withFileLock(lockTarget, async () => {
      const targetDir = await ensureSecureBackupDirs(target);
      const shortHash = computeSha256(content).slice(0, 8);

      if (deduplicateLatest) {
        const existingNames = (await fs.readdir(targetDir).catch(() => []))
          .filter((name) => BACKUP_ID_REGEX.test(name))
          .sort()
          .reverse();
        if (existingNames.length > 0) {
          const latestContent = await fs
            .readFile(path.join(targetDir, existingNames[0]), 'utf8')
            .catch(() => null);
          if (latestContent === content) {
            return existingNames[0];
          }
        }
      }

      let now = new Date();
      let backupId = `${formatBackupTimestamp(now)}__${shortHash}.bak`;
      let destPath = path.join(targetDir, backupId);
      let attempt = 0;
      while (attempt < 5) {
        try {
          await fs.access(destPath);
          attempt += 1;
          now = new Date(now.getTime() + 1);
          backupId = `${formatBackupTimestamp(now)}__${shortHash}.bak`;
          destPath = path.join(targetDir, backupId);
        } catch {
          break;
        }
      }

      const mode = target === 'env' ? 0o600 : 0o600;
      await writeFileAtomicInDir(destPath, content, mode);
      await enforceRetentionUnlocked(targetDir);
      return backupId;
    });
  }

  async function listBackups(target) {
    if (target !== undefined && target !== null && String(target).trim() !== '') {
      const check = assertValidTarget(target);
      if (!check.ok) return check;
      const cleanTarget = check.target;
      const targetDir = resolveTargetDir(cleanTarget);
      const entries = await fs.readdir(targetDir, { withFileTypes: true }).catch((err) => {
        if (err?.code === 'ENOENT') return [];
        throw err;
      });

      const items = [];
      for (const entry of entries) {
        if (!entry.isFile() || !BACKUP_ID_REGEX.test(entry.name)) continue;
        const fullPath = path.join(targetDir, entry.name);
        const [stat, content] = await Promise.all([
          fs.stat(fullPath),
          fs.readFile(fullPath, 'utf8'),
        ]);
        items.push({
          id: entry.name,
          target: cleanTarget,
          createdAt: parseTimestampFromBackupId(entry.name, new Date(stat.mtimeMs).toISOString()),
          sizeBytes: stat.size,
          sha256: computeSha256(content),
        });
      }

      items.sort((a, b) => b.id.localeCompare(a.id));
      return {
        ok: true,
        target: cleanTarget,
        backups: items,
      };
    }

    const allItems = [];
    for (const t of BACKUP_TARGETS) {
      const res = await listBackups(t);
      if (res.ok) {
        allItems.push(...res.backups);
      }
    }
    allItems.sort((a, b) => b.id.localeCompare(a.id));
    return {
      ok: true,
      target: 'all',
      backups: allItems,
    };
  }

  async function getBackup(target, backupId) {
    const targetCheck = assertValidTarget(target);
    if (!targetCheck.ok) return targetCheck;

    const idCheck = assertValidBackupId(backupId);
    if (!idCheck.ok) return idCheck;

    const { filePath } = resolveBackupFilePath(targetCheck.target, idCheck.backupId);
    let raw;
    let stat;
    try {
      [raw, stat] = await Promise.all([fs.readFile(filePath, 'utf8'), fs.stat(filePath)]);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: false,
          status: 404,
          code: 'BACKUP_NOT_FOUND',
          message: `Backup "${idCheck.backupId}" untuk target "${targetCheck.target}" tidak ditemukan.`,
          details: { target: targetCheck.target, backupId: idCheck.backupId },
        };
      }
      throw err;
    }

    const isEnv = targetCheck.target === 'env';
    const content = isEnv ? maskEnvText(raw) : raw;

    return {
      ok: true,
      data: {
        id: idCheck.backupId,
        target: targetCheck.target,
        createdAt: parseTimestampFromBackupId(
          idCheck.backupId,
          new Date(stat.mtimeMs).toISOString()
        ),
        content,
        masked: isEnv,
        sha256: computeSha256(raw),
      },
    };
  }

  function validateBackupContent(target, rawContent) {
    if (/\0/.test(rawContent)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_BACKUP_CONTENT',
        message: 'Isi backup mengandung karakter null byte tidak valid.',
      };
    }

    if (target === 'permissions') {
      let parsed;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_BACKUP_CONTENT',
          message: 'Backup permissions.json bukan JSON yang valid.',
        };
      }

      const validated = validatePermissionsMutation(parsed, createDefaultPermissions(), {
        botAdminUserIds: runtimeConfig?.botAdminUserIds,
      });
      if (!validated.ok) {
        return {
          ok: false,
          status: validated.code === 'GUARDRAIL_VIOLATION' ? 403 : 400,
          code: validated.code,
          message: validated.error,
          details: validated.details || {},
        };
      }

      return {
        ok: true,
        normalizedText: `${JSON.stringify(validated.policy, null, 2)}\n`,
      };
    }

    if (target === 'settings') {
      let parsed;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_BACKUP_CONTENT',
          message: 'Backup settings.json bukan JSON yang valid.',
        };
      }

      const validated = validateSettingsUpdate(parsed, createDefaultSettings(runtimeConfig));
      if (!validated.ok) {
        return {
          ok: false,
          status: 400,
          code: validated.code,
          message: validated.error,
          details: validated.details || {},
        };
      }

      return {
        ok: true,
        normalizedText: `${JSON.stringify(validated.settings, null, 2)}\n`,
      };
    }

    if (target === 'memory') {
      parseMemoryMarkdown(rawContent);
      return { ok: true, normalizedText: rawContent };
    }

    if (target === 'env') {
      parseEnvDocument(rawContent);
      return { ok: true, normalizedText: rawContent };
    }

    return { ok: true, normalizedText: rawContent };
  }

  async function restoreBackup(target, backupId) {
    const targetCheck = assertValidTarget(target);
    if (!targetCheck.ok) return targetCheck;

    const idCheck = assertValidBackupId(backupId);
    if (!idCheck.ok) return idCheck;

    const cleanTarget = targetCheck.target;
    const cleanId = idCheck.backupId;
    const targetFilePath = targetFiles[cleanTarget];
    if (!targetFilePath) {
      return {
        ok: false,
        status: 500,
        code: 'INTERNAL_ERROR',
        message: `Path target "${cleanTarget}" tidak terkonfigurasi untuk restore.`,
      };
    }

    const { filePath: backupFilePath } = resolveBackupFilePath(cleanTarget, cleanId);
    let backupContent;
    try {
      backupContent = await fs.readFile(backupFilePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: false,
          status: 404,
          code: 'BACKUP_NOT_FOUND',
          message: `Backup "${cleanId}" untuk target "${cleanTarget}" tidak ditemukan.`,
          details: { target: cleanTarget, backupId: cleanId },
        };
      }
      throw err;
    }

    const validation = validateBackupContent(cleanTarget, backupContent);
    if (!validation.ok) {
      return validation;
    }

    const restoredText = validation.normalizedText;
    const resolvedTargetPath = path.resolve(String(targetFilePath));

    const restoreResult = await withFileLock(resolvedTargetPath, async () => {
      let currentContent = null;
      try {
        currentContent = await fs.readFile(resolvedTargetPath, 'utf8');
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }

      let safetyBackupId = null;
      if (currentContent !== null) {
        safetyBackupId = await createSnapshot(cleanTarget, currentContent, {
          deduplicateLatest: false,
        });
      }

      const mode = cleanTarget === 'env' ? 0o600 : 0o644;
      await writeFileAtomicInDir(resolvedTargetPath, restoredText, mode);

      return {
        currentContent,
        safetyBackupId,
        sha256: computeSha256(restoredText),
      };
    });

    // Jalankan sinkronisasi / reload store setelah file lock target dilepas agar tidak deadlock
    if (cleanTarget === 'memory' && memoryStore) {
      await memoryStore.sync();
    } else if (cleanTarget === 'permissions' && permissionsStore) {
      await permissionsStore.load();
    } else if (cleanTarget === 'settings' && settingsStore) {
      const loaded = await settingsStore.load();
      if (memoryStore && loaded?.settings?.memory?.maxEntries) {
        memoryStore.setMaxEntries(loaded.settings.memory.maxEntries);
      }
    } else if (cleanTarget === 'env' && runtimeConfig) {
      const prevEnvValues =
        restoreResult.currentContent !== null
          ? parseEnvDocument(restoreResult.currentContent).values
          : new Map();
      const restoredEnvValues = parseEnvDocument(restoredText).values;
      for (const prevKey of prevEnvValues.keys()) {
        if (!restoredEnvValues.has(prevKey)) {
          restoredEnvValues.set(prevKey, '');
        }
      }
      syncRuntimeConfigFromEnv(runtimeConfig, restoredEnvValues);
    }

    return {
      ok: true,
      data: {
        target: cleanTarget,
        restoredFrom: cleanId,
        safetyBackupId: restoreResult.safetyBackupId,
        sha256: restoreResult.sha256,
      },
    };
  }

  return {
    backupsDir: resolvedBackupsDir,
    createSnapshot,
    listBackups,
    getBackup,
    restoreBackup,
  };
}
