import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from './fileLock.js';

export function computeSha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

async function writeFileAtomicInSameDir(targetPath, content, mode = 0o644) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const base = path.basename(targetPath);
  const tempPath = path.join(
    dir,
    `.${base}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  );
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode });
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

export function createJsonStore({
  filePath,
  defaultValue = () => ({}),
  normalize = (data) => data,
  bootstrapOnMissing = true,
  fileMode = 0o644,
  lockOptions = {},
} = {}) {
  if (!filePath) {
    throw new Error('createJsonStore membutuhkan parameter filePath.');
  }

  const resolvedPath = path.resolve(String(filePath));

  let lastMtimeMs = null;
  let lastSize = null;
  let lastSha256 = null;
  let lastUpdatedAt = null;
  let lastValidSnapshot = null;

  function resolveDefault() {
    const raw = typeof defaultValue === 'function' ? defaultValue() : structuredClone(defaultValue);
    return normalize(raw);
  }

  async function writeNormalizedUnlocked(normalizedData) {
    const serialized = `${JSON.stringify(normalizedData, null, 2)}\n`;
    await writeFileAtomicInSameDir(resolvedPath, serialized, fileMode);
    const stat = await fs.stat(resolvedPath);
    const sha256 = computeSha256(serialized);

    lastMtimeMs = stat.mtimeMs;
    lastSize = stat.size;
    lastSha256 = sha256;
    lastUpdatedAt = new Date(stat.mtimeMs).toISOString();
    lastValidSnapshot = structuredClone(normalizedData);

    return {
      ok: true,
      data: structuredClone(lastValidSnapshot),
      sha256,
      sizeBytes: stat.size,
      updatedAt: lastUpdatedAt,
    };
  }

  async function readUnlocked() {
    let stat;
    try {
      stat = await fs.stat(resolvedPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        throw err;
      }

      if (bootstrapOnMissing) {
        const bootstrapped = resolveDefault();
        const written = await writeNormalizedUnlocked(bootstrapped);
        return {
          ...written,
          changed: true,
          corrupted: false,
          bootstrapped: true,
        };
      }

      if (lastValidSnapshot !== null) {
        return {
          ok: true,
          data: structuredClone(lastValidSnapshot),
          sha256: lastSha256,
          sizeBytes: lastSize ?? 0,
          updatedAt: lastUpdatedAt,
          changed: false,
          corrupted: false,
          bootstrapped: false,
        };
      }

      const fallback = resolveDefault();
      return {
        ok: true,
        data: structuredClone(fallback),
        sha256: null,
        sizeBytes: 0,
        updatedAt: null,
        changed: false,
        corrupted: false,
        bootstrapped: false,
      };
    }

    if (
      lastValidSnapshot !== null &&
      stat.mtimeMs === lastMtimeMs &&
      stat.size === lastSize
    ) {
      return {
        ok: true,
        data: structuredClone(lastValidSnapshot),
        sha256: lastSha256,
        sizeBytes: lastSize,
        updatedAt: lastUpdatedAt,
        changed: false,
        corrupted: false,
        bootstrapped: false,
      };
    }

    try {
      const raw = await fs.readFile(resolvedPath, 'utf8');
      const parsed = JSON.parse(raw);
      const normalized = normalize(parsed);
      const sha256 = computeSha256(raw);
      const prevSha = lastSha256;

      lastMtimeMs = stat.mtimeMs;
      lastSize = stat.size;
      lastSha256 = sha256;
      lastUpdatedAt = new Date(stat.mtimeMs).toISOString();
      lastValidSnapshot = structuredClone(normalized);

      return {
        ok: true,
        data: structuredClone(lastValidSnapshot),
        sha256,
        sizeBytes: stat.size,
        updatedAt: lastUpdatedAt,
        changed: prevSha !== null && prevSha !== sha256,
        corrupted: false,
        bootstrapped: false,
      };
    } catch (err) {
      console.warn(
        `[JsonStore] Gagal membaca/mem-parsing ${path.basename(resolvedPath)}, mempertahankan snapshot valid terakhir: ${err?.message || err}`
      );

      if (lastValidSnapshot !== null) {
        return {
          ok: true,
          data: structuredClone(lastValidSnapshot),
          sha256: lastSha256,
          sizeBytes: lastSize ?? stat.size,
          updatedAt: lastUpdatedAt,
          changed: false,
          corrupted: true,
          bootstrapped: false,
        };
      }

      const fallback = resolveDefault();
      lastValidSnapshot = structuredClone(fallback);
      lastUpdatedAt = new Date(stat.mtimeMs).toISOString();
      return {
        ok: true,
        data: structuredClone(fallback),
        sha256: null,
        sizeBytes: stat.size,
        updatedAt: lastUpdatedAt,
        changed: false,
        corrupted: true,
        bootstrapped: false,
      };
    }
  }

  async function read() {
    // Fast-path stat check tanpa lock jika file sudah ter-cache dan tidak berubah
    if (lastValidSnapshot !== null) {
      try {
        const stat = await fs.stat(resolvedPath);
        if (stat.mtimeMs === lastMtimeMs && stat.size === lastSize) {
          return {
            ok: true,
            data: structuredClone(lastValidSnapshot),
            sha256: lastSha256,
            sizeBytes: lastSize,
            updatedAt: lastUpdatedAt,
            changed: false,
            corrupted: false,
            bootstrapped: false,
          };
        }
      } catch {
        // Lanjutkan ke jalur terkunci bila file belum ada atau perlu dipulihkan
      }
    }

    return withFileLock(resolvedPath, readUnlocked, lockOptions);
  }

  async function checkConflictUnlocked(expectedHash) {
    if (!expectedHash) return null;
    try {
      const [raw, stat] = await Promise.all([
        fs.readFile(resolvedPath, 'utf8'),
        fs.stat(resolvedPath),
      ]);
      const currentHash = computeSha256(raw);
      if (currentHash !== expectedHash) {
        return {
          ok: false,
          code: 'CONFLICT_MODIFIED',
          error: 'File konfigurasi sudah berubah di disk sejak terakhir kali dimuat.',
          details: {
            currentHash,
            serverUpdatedAt: new Date(stat.mtimeMs).toISOString(),
          },
        };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          ok: false,
          code: 'CONFLICT_MODIFIED',
          error: 'File konfigurasi belum ada atau baru dihapus di disk.',
          details: {
            currentHash: null,
            serverUpdatedAt: null,
          },
        };
      }
      throw err;
    }
    return null;
  }

  async function write(nextData, { expectedHash = null } = {}) {
    return withFileLock(
      resolvedPath,
      async () => {
        const conflict = await checkConflictUnlocked(expectedHash);
        if (conflict) return conflict;

        const normalized = normalize(nextData);
        return writeNormalizedUnlocked(normalized);
      },
      lockOptions
    );
  }

  async function update(updaterFn, { expectedHash = null } = {}) {
    if (typeof updaterFn !== 'function') {
      throw new TypeError('Parameter updaterFn harus berupa fungsi.');
    }

    return withFileLock(
      resolvedPath,
      async () => {
        const conflict = await checkConflictUnlocked(expectedHash);
        if (conflict) return conflict;

        const current = await readUnlocked();
        const nextCandidate = await updaterFn(structuredClone(current.data), current);
        if (nextCandidate && nextCandidate.ok === false) {
          return nextCandidate;
        }
        const payload = nextCandidate && nextCandidate.data !== undefined && nextCandidate.ok === true
          ? nextCandidate.data
          : nextCandidate;
        const normalized = normalize(payload);
        return writeNormalizedUnlocked(normalized);
      },
      lockOptions
    );
  }

  function getCachedSnapshot() {
    return {
      data: lastValidSnapshot !== null ? structuredClone(lastValidSnapshot) : null,
      sha256: lastSha256,
      sizeBytes: lastSize,
      updatedAt: lastUpdatedAt,
    };
  }

  return {
    filePath: resolvedPath,
    read,
    write,
    update,
    getCachedSnapshot,
  };
}
