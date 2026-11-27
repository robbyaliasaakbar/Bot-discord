import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../../src/utils/fileLock.js';
import { redactSecrets } from '../utils/redact.js';

const MAX_TAIL_BYTES = 64 * 1024;

export function createAuditService({ auditLogFile, extraSecretsFn = () => [] } = {}) {
  if (!auditLogFile) {
    throw new Error('createAuditService membutuhkan auditLogFile.');
  }

  const resolvedPath = path.resolve(String(auditLogFile));

  async function logEvent({
    actor = 'admin',
    action,
    target = null,
    status = 'ok',
    ip = null,
    details = {},
  }) {
    const entry = {
      ts: new Date().toISOString(),
      actor: String(actor || 'admin'),
      action: String(action || 'unknown'),
      target: target ? String(target) : null,
      status: String(status || 'ok'),
      ip: ip ? String(ip) : null,
      details: details && typeof details === 'object' ? details : {},
    };

    const redactedLine = redactSecrets(JSON.stringify(entry), extraSecretsFn());

    await withFileLock(resolvedPath, async () => {
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
      await fs.appendFile(resolvedPath, `${redactedLine}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    });

    return JSON.parse(redactedLine);
  }

  async function readRecent({ limit = 50 } = {}) {
    const clampedLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
    let stat;
    try {
      stat = await fs.stat(resolvedPath);
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }

    if (stat.size === 0) return [];

    const readSize = Math.min(stat.size, MAX_TAIL_BYTES);
    const startOffset = stat.size - readSize;
    const buffer = Buffer.alloc(readSize);

    const handle = await fs.open(resolvedPath, 'r');
    try {
      await handle.read(buffer, 0, readSize, startOffset);
    } finally {
      await handle.close();
    }

    let raw = buffer.toString('utf8');
    if (startOffset > 0) {
      const firstNewline = raw.indexOf('\n');
      raw = firstNewline !== -1 ? raw.slice(firstNewline + 1) : '';
    }

    const lines = raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    const parsed = [];
    for (let i = lines.length - 1; i >= 0 && parsed.length < clampedLimit; i--) {
      try {
        parsed.push(JSON.parse(lines[i]));
      } catch {
        // Lewati baris audit yang tidak valid
      }
    }

    return parsed;
  }

  return {
    filePath: resolvedPath,
    logEvent,
    readRecent,
  };
}
