import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

const DEFAULT_TIMEOUT_MS = 2500;

function mapIpcErrorToHttpStatus(code) {
  switch (code) {
    case 'GUILD_NOT_FOUND':
    case 'CHANNEL_NOT_FOUND':
    case 'MESSAGE_NOT_FOUND':
    case 'HISTORY_CHANNEL_NOT_FOUND':
    case 'NOT_FOUND':
      return 404;
    case 'ONLY_SELF_MESSAGE_EDITABLE':
    case 'ONLY_SELF_MESSAGE_DELETABLE':
    case 'DISCORD_PERMISSION_DENIED':
    case 'FORBIDDEN':
      return 403;
    case 'VALIDATION_ERROR':
    case 'BAD_REQUEST':
    case 'MUSIC_ACTION_FAILED':
    case 'UNSUPPORTED_CHANNEL_TYPE':
      return 400;
    case 'PAYLOAD_TOO_LARGE':
      return 413;
    case 'UNKNOWN_ACTION':
    case 'NOT_SUPPORTED':
      return 501;
    case 'DISCORD_API_ERROR':
      return 502;
    default:
      return 500;
  }
}

export function createBotIpcClient({ socketPath, defaultTimeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!socketPath) {
    throw new Error('createBotIpcClient membutuhkan socketPath.');
  }

  const resolvedSocketPath = path.resolve(String(socketPath));

  function call(action, params = {}, { timeoutMs = defaultTimeoutMs } = {}) {
    return new Promise((resolve) => {
      const requestId = randomBytes(6).toString('hex');
      const socket = net.createConnection({ path: resolvedSocketPath });
      let settled = false;
      let buffer = '';

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners();
        if (!socket.destroyed) {
          socket.destroy();
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          ok: false,
          status: 503,
          code: 'BOT_OFFLINE',
          message: 'Koneksi IPC ke bot Discord timeout (bot sedang offline atau sibuk).',
        });
      }, Math.max(100, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
      timer.unref?.();

      socket.once('error', (err) => {
        const offlineCodes = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENOTSOCK']);
        if (offlineCodes.has(err?.code)) {
          finish({
            ok: false,
            status: 503,
            code: 'BOT_OFFLINE',
            message: 'Bot Discord sedang offline (IPC socket tidak tersedia).',
          });
          return;
        }
        finish({
          ok: false,
          status: 503,
          code: 'BOT_OFFLINE',
          message: `Gagal terhubung ke IPC bot Discord: ${err?.message || 'error tidak diketahui'}`,
        });
      });

      socket.once('connect', () => {
        try {
          socket.write(`${JSON.stringify({ id: requestId, action, params })}\n`);
        } catch (err) {
          finish({
            ok: false,
            status: 503,
            code: 'BOT_OFFLINE',
            message: `Gagal mengirim perintah IPC ke bot: ${err?.message || 'socket tertutup'}`,
          });
        }
      });

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const rawLine = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          newlineIdx = buffer.indexOf('\n');

          if (!rawLine) continue;
          let parsed;
          try {
            parsed = JSON.parse(rawLine);
          } catch {
            finish({
              ok: false,
              status: 502,
              code: 'IPC_BAD_RESPONSE',
              message: 'Respons IPC dari bot tidak berformat JSON valid.',
            });
            return;
          }

          if (parsed.id !== undefined && parsed.id !== null && parsed.id !== requestId) {
            continue;
          }

          if (parsed.ok) {
            finish({
              ok: true,
              data: parsed.data ?? {},
            });
            return;
          }

          const errCode = parsed.error?.code || 'IPC_ERROR';
          const status = Number.isInteger(parsed.status)
            ? parsed.status
            : mapIpcErrorToHttpStatus(errCode);
          finish({
            ok: false,
            status,
            code: errCode,
            message: parsed.error?.message || 'Perintah IPC gagal dijalankan oleh bot.',
            details: parsed.error?.details || {},
          });
          return;
        }
      });

      socket.once('end', () => {
        finish({
          ok: false,
          status: 503,
          code: 'BOT_OFFLINE',
          message: 'Koneksi IPC ditutup oleh bot sebelum mengirim respons.',
        });
      });
    });
  }

  return {
    socketPath: resolvedSocketPath,
    call,
  };
}
