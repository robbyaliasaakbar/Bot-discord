import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_TTL_MS = 10_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MIN_RETRY_MS = 10;
const DEFAULT_MAX_RETRY_MS = 45;
const UNPARSEABLE_GRACE_MS = 2_000;

// Antrean in-process per lockPath agar pemanggilan paralel di proses yang sama langsung terurut tanpa polling disk
const inProcessQueues = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitterDelay(minMs, maxMs) {
  const span = Math.max(0, maxMs - minMs);
  return minMs + Math.floor(Math.random() * (span + 1));
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'EPERM') {
      return true;
    }
    return false;
  }
}

function parseCreatedAtMs(value, fallbackMs) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallbackMs;
}

async function tryRecoverStaleLock(lockPath, ttlMs, now = Date.now()) {
  let stat;
  try {
    stat = await fs.stat(lockPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    return false;
  }

  let raw = '';
  try {
    raw = await fs.readFile(lockPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    return false;
  }

  let isStale = false;
  const trimmed = raw.trim();

  if (!trimmed) {
    // Lock file baru saja dibuka ('wx') dan mungkin sedang ditulis oleh proses lain; beri masa tenggang singkat
    if (now - stat.mtimeMs > Math.min(ttlMs, UNPARSEABLE_GRACE_MS)) {
      isStale = true;
    }
  } else {
    try {
      const parsed = JSON.parse(trimmed);
      const pid = Number.parseInt(parsed?.pid, 10);
      const createdAtMs = parseCreatedAtMs(parsed?.createdAt, stat.mtimeMs);
      const ageMs = now - createdAtMs;

      if (Number.isInteger(pid) && pid > 0 && !isProcessAlive(pid)) {
        isStale = true;
      } else if (ageMs > ttlMs) {
        isStale = true;
      }
    } catch {
      if (now - stat.mtimeMs > Math.min(ttlMs, UNPARSEABLE_GRACE_MS)) {
        isStale = true;
      }
    }
  }

  if (!isStale) {
    return false;
  }

  // Gunakan rename atomik agar hanya satu proses yang memindahkan lock stale ini
  const staleTempPath = `${lockPath}.stale-${process.pid}-${Date.now()}-${randomBytes(3).toString('hex')}`;
  try {
    await fs.rename(lockPath, staleTempPath);
    await fs.unlink(staleTempPath).catch(() => {});
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    return false;
  }
}

async function acquireLockOnDisk(
  lockPath,
  {
    ttlMs = DEFAULT_TTL_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    minRetryMs = DEFAULT_MIN_RETRY_MS,
    maxRetryMs = DEFAULT_MAX_RETRY_MS,
  } = {}
) {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const createdAt = Date.now();
    const payload = {
      pid: process.pid,
      createdAt,
    };

    let handle = null;
    try {
      handle = await fs.open(lockPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(payload), 'utf8');
      await handle.close();
      handle = null;

      return {
        lockPath,
        pid: payload.pid,
        createdAt: payload.createdAt,
      };
    } catch (err) {
      if (handle) {
        await handle.close().catch(() => {});
        await fs.unlink(lockPath).catch(() => {});
      }

      if (err?.code !== 'EEXIST') {
        throw err;
      }

      const recovered = await tryRecoverStaleLock(lockPath, ttlMs, Date.now());
      if (recovered) {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Gagal memperoleh advisory file lock "${path.basename(lockPath)}" dalam ${timeoutMs} ms.`);
      }

      await sleep(jitterDelay(minRetryMs, maxRetryMs));
    }
  }
}

async function releaseLockOnDisk(lockToken) {
  if (!lockToken?.lockPath) return;
  try {
    const raw = await fs.readFile(lockToken.lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      Number(parsed.pid) === Number(lockToken.pid) &&
      parsed.createdAt === lockToken.createdAt
    ) {
      await fs.unlink(lockToken.lockPath).catch(() => {});
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      await fs.unlink(lockToken.lockPath).catch(() => {});
    }
  }
}

/**
 * Menjalankan task di dalam advisory file lock lintas-proses (O_CREAT | O_EXCL)
 * sekaligus menserialisasikan pemanggil paralel di dalam proses yang sama.
 */
export async function withFileLock(targetPath, task, options = {}) {
  if (typeof task !== 'function') {
    throw new TypeError('Parameter task pada withFileLock harus berupa fungsi.');
  }

  const resolvedTarget = path.resolve(String(targetPath));
  const lockPath = options.lockPath ? path.resolve(String(options.lockPath)) : `${resolvedTarget}.lock`;

  const previous = inProcessQueues.get(lockPath) || Promise.resolve();
  const currentRun = previous.then(
    async () => {
      const token = await acquireLockOnDisk(lockPath, options);
      try {
        return await task();
      } finally {
        await releaseLockOnDisk(token);
      }
    },
    async () => {
      const token = await acquireLockOnDisk(lockPath, options);
      try {
        return await task();
      } finally {
        await releaseLockOnDisk(token);
      }
    }
  );

  const tracked = currentRun.catch(() => {});
  inProcessQueues.set(lockPath, tracked);

  try {
    return await currentRun;
  } finally {
    if (inProcessQueues.get(lockPath) === tracked) {
      inProcessQueues.delete(lockPath);
    }
  }
}
