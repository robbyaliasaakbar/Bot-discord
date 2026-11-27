import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import { applySecurityHeaders } from '../utils/http.js';
import { redactSecrets } from '../utils/redact.js';
import { ENV_WHITELIST } from './envService.js';

const execFileAsync = promisify(execFile);
const MAX_LOG_TAIL_BYTES = 64 * 1024;
const SSE_PING_INTERVAL_MS = 15_000;
const LOG_POLL_INTERVAL_MS = 250;

function extractTimestamp(line, fallbackIso) {
  const isoMatch = String(line || '').match(
    /^(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?)/
  );
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

async function readTailChunk(filePath, maxBytes = MAX_LOG_TAIL_BYTES) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, size: 0, mtimeMs: 0, text: '', truncated: false };
    }
    throw err;
  }

  if (stat.size === 0) {
    return { exists: true, size: 0, mtimeMs: stat.mtimeMs, text: '', truncated: false };
  }

  const readBytes = Math.min(stat.size, maxBytes);
  const startOffset = stat.size - readBytes;
  const buffer = Buffer.alloc(readBytes);

  const handle = await fsp.open(filePath, 'r');
  try {
    await handle.read(buffer, 0, readBytes, startOffset);
  } finally {
    await handle.close();
  }

  let text = buffer.toString('utf8');
  if (startOffset > 0) {
    const firstNewline = text.indexOf('\n');
    text = firstNewline !== -1 ? text.slice(firstNewline + 1) : '';
  }

  return {
    exists: true,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    text,
    truncated: stat.size > maxBytes,
  };
}

export function createProcessManager({
  runtimeConfig,
  botIpcClient,
  extraSecretsFn = () => [],
  execFileFn = execFileAsync,
  spawnFn = spawn,
} = {}) {
  if (!runtimeConfig) {
    throw new Error('createProcessManager membutuhkan runtimeConfig.');
  }

  const activeSseStreams = new Set();
  let managedChild = null;
  let pm2Cache = { ts: 0, value: null };
  const usingCustomExecFile = execFileFn !== execFileAsync;

  function isManagedChildAlive() {
    return Boolean(managedChild && managedChild.exitCode === null && !managedChild.killed);
  }

  async function isPm2DaemonLikelyRunning() {
    if (usingCustomExecFile) return true;
    if (process.env.pm_id !== undefined || process.env.PM2_HOME) {
      const pm2Home = process.env.PM2_HOME || (process.env.HOME ? path.join(process.env.HOME, '.pm2') : null);
      if (!pm2Home) return false;
      try {
        await fsp.access(path.join(pm2Home, 'pm2.pid'));
        return true;
      } catch {
        return false;
      }
    }
    if (!process.env.HOME) return false;
    try {
      await fsp.access(path.join(process.env.HOME, '.pm2', 'pm2.pid'));
      return true;
    } catch {
      return false;
    }
  }

  async function probePm2({ bypassCache = false } = {}) {
    const now = Date.now();
    if (!bypassCache && now - pm2Cache.ts < 3000) {
      return pm2Cache.value;
    }

    const likelyRunning = await isPm2DaemonLikelyRunning();
    if (!likelyRunning) {
      pm2Cache = { ts: now, value: null };
      return null;
    }

    try {
      const { stdout } = await execFileFn('pm2', ['jlist'], {
        timeout: 3000,
        maxBuffer: 1024 * 1024,
      });
      const list = JSON.parse(String(stdout || '[]'));
      if (!Array.isArray(list)) {
        pm2Cache = { ts: now, value: null };
        return null;
      }
      const botApp = list.find((item) => item?.name === runtimeConfig.pm2AppName) || null;
      const panelApp = list.find((item) => item?.name === runtimeConfig.panelAppName) || null;
      const result = botApp ? { botApp, panelApp } : null;
      pm2Cache = { ts: now, value: result };
      return result;
    } catch {
      pm2Cache = { ts: now, value: null };
      return null;
    }
  }

  async function resolveLogFiles(source) {
    const pm2 = await probePm2().catch(() => null);
    if (source === 'panel') {
      const fallbackOut = path.join(runtimeConfig.logsDir, 'panel-out.log');
      const fallbackErr = path.join(runtimeConfig.logsDir, 'panel-err.log');
      return {
        out: pm2?.panelApp?.pm2_env?.pm_out_log_path || fallbackOut,
        err: pm2?.panelApp?.pm2_env?.pm_err_log_path || fallbackErr,
      };
    }

    const fallbackOut = path.join(runtimeConfig.logsDir, 'bot-out.log');
    const fallbackErr = path.join(runtimeConfig.logsDir, 'bot-err.log');
    return {
      out: pm2?.botApp?.pm2_env?.pm_out_log_path || fallbackOut,
      err: pm2?.botApp?.pm2_env?.pm_err_log_path || fallbackErr,
    };
  }

  async function getStatus() {
    const pm2 = await probePm2();
    if (pm2?.botApp) {
      const app = pm2.botApp;
      const pm2Status = app.pm2_env?.status || 'stopped';
      const memBytes = Number(app.monit?.memory);
      return {
        driver: 'pm2',
        online: pm2Status === 'online',
        status: pm2Status,
        pid: app.pid || null,
        memoryRssMb: Number.isFinite(memBytes) && memBytes > 0
          ? Number((memBytes / (1024 * 1024)).toFixed(1))
          : null,
      };
    }

    if (isManagedChildAlive()) {
      return {
        driver: 'local_child',
        online: true,
        status: 'online',
        pid: managedChild.pid || null,
        memoryRssMb: null,
      };
    }

    if (botIpcClient) {
      const ipc = await botIpcClient.call('overview', {}, { timeoutMs: 800 });
      if (ipc.ok) {
        return {
          driver: 'external',
          online: true,
          status: 'online',
          pid: ipc.data?.pid ?? null,
          memoryRssMb: ipc.data?.memoryRssMb ?? null,
        };
      }
    }

    return {
      driver: 'offline',
      online: false,
      status: 'stopped',
      pid: null,
      memoryRssMb: null,
    };
  }

  async function buildChildBotEnv() {
    const childEnv = { ...process.env };
    if (!runtimeConfig.envFile) {
      return childEnv;
    }

    let rawEnv;
    try {
      rawEnv = await fsp.readFile(path.resolve(String(runtimeConfig.envFile)), 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return childEnv;
      }
      throw err;
    }

    const parsedEnv = dotenv.parse(rawEnv);
    for (const meta of ENV_WHITELIST) {
      delete childEnv[meta.key];
    }

    for (const [key, val] of Object.entries(parsedEnv)) {
      if (val === '') {
        delete childEnv[key];
      } else {
        childEnv[key] = val;
      }
    }

    return childEnv;
  }

  async function startLocalChild() {
    if (isManagedChildAlive()) {
      return {
        ok: true,
        action: 'start',
        driver: 'local_child',
        status: 'already_running',
        pid: managedChild.pid,
      };
    }

    if (botIpcClient) {
      const probe = await botIpcClient.call('overview', {}, { timeoutMs: 600 });
      if (probe.ok) {
        return {
          ok: true,
          action: 'start',
          driver: 'external',
          status: 'already_running',
          pid: probe.data?.pid ?? null,
        };
      }
    }

    await fsp.mkdir(runtimeConfig.logsDir, { recursive: true });
    const outPath = path.join(runtimeConfig.logsDir, 'bot-out.log');
    const errPath = path.join(runtimeConfig.logsDir, 'bot-err.log');
    const childEnv = await buildChildBotEnv();

    const outFd = fs.openSync(outPath, 'a', 0o640);
    const errFd = fs.openSync(errPath, 'a', 0o640);

    let child;
    try {
      child = spawnFn(process.execPath, [runtimeConfig.botScriptPath], {
        cwd: runtimeConfig.rootDir,
        env: childEnv,
        stdio: ['ignore', outFd, errFd],
        detached: false,
      });
    } finally {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }

    managedChild = child;
    child.once('exit', () => {
      if (managedChild === child) {
        managedChild = null;
      }
    });
    child.once('error', () => {
      if (managedChild === child) {
        managedChild = null;
      }
    });

    await new Promise((r) => setTimeout(r, 150));
    if (child.exitCode !== null && child.exitCode !== 0) {
      managedChild = null;
      return {
        ok: false,
        status: 500,
        code: 'BOT_START_FAILED',
        message: `Proses bot langsung berhenti dengan exit code ${child.exitCode}. Periksa logs/bot-err.log.`,
      };
    }

    return {
      ok: true,
      action: 'start',
      driver: 'local_child',
      status: 'started',
      pid: child.pid || null,
    };
  }

  async function stopLocalChild() {
    if (isManagedChildAlive()) {
      const child = managedChild;
      const exitPromise = new Promise((resolve) => {
        child.once('exit', () => resolve(true));
      });

      if (botIpcClient) {
        await botIpcClient.call('shutdown', {}, { timeoutMs: 1200 }).catch(() => {});
      }

      const exitedGracefully = await Promise.race([
        exitPromise,
        new Promise((r) => setTimeout(() => r(false), 1200)),
      ]);

      if (!exitedGracefully && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        const exitedTerm = await Promise.race([
          exitPromise,
          new Promise((r) => setTimeout(() => r(false), 1500)),
        ]);
        if (!exitedTerm && child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }

      if (managedChild === child) {
        managedChild = null;
      }

      return {
        ok: true,
        action: 'stop',
        driver: 'local_child',
        status: 'stopped',
      };
    }

    if (botIpcClient) {
      const ipc = await botIpcClient.call('shutdown', {}, { timeoutMs: 1500 });
      if (ipc.ok) {
        await new Promise((r) => setTimeout(r, 200));
        return {
          ok: true,
          action: 'stop',
          driver: 'external',
          status: 'stopped',
        };
      }
    }

    return {
      ok: true,
      action: 'stop',
      driver: 'offline',
      status: 'already_stopped',
    };
  }

  async function controlBot(action) {
    if (!['start', 'restart', 'stop'].includes(action)) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        message: `Aksi kontrol bot "${action}" tidak valid.`,
      };
    }

    const pm2 = await probePm2({ bypassCache: true });
    if (pm2?.botApp) {
      try {
        const pm2Args =
          action === 'restart'
            ? ['restart', runtimeConfig.pm2AppName, '--update-env']
            : [action, runtimeConfig.pm2AppName];
        const execOpts = { timeout: 15_000 };
        if (action === 'start' || action === 'restart') {
          execOpts.env = await buildChildBotEnv();
        }
        await execFileFn('pm2', pm2Args, execOpts);
        pm2Cache = { ts: 0, value: null };
        const after = await getStatus();
        return {
          ok: true,
          data: {
            action,
            driver: 'pm2',
            status: after.status,
            pid: after.pid,
          },
        };
      } catch (err) {
        return {
          ok: false,
          status: 500,
          code: 'PROCESS_CONTROL_FAILED',
          message: `Gagal menjalankan pm2 ${action} ${runtimeConfig.pm2AppName}: ${err?.message || err}`,
        };
      }
    }

    if (action === 'start') {
      const res = await startLocalChild();
      return res.ok ? { ok: true, data: res } : res;
    }

    if (action === 'stop') {
      const res = await stopLocalChild();
      return { ok: true, data: res };
    }

    // restart
    await stopLocalChild();
    const startRes = await startLocalChild();
    if (!startRes.ok) return startRes;
    return {
      ok: true,
      data: {
        ...startRes,
        action: 'restart',
      },
    };
  }

  async function readLogs({ source = 'bot', type = 'all', lines = 200 } = {}) {
    const cleanSource = String(source || 'bot').trim().toLowerCase();
    const cleanType = String(type || 'all').trim().toLowerCase();
    const lineLimit = Math.min(Math.max(Number.parseInt(lines, 10) || 200, 1), 1000);

    if (!['bot', 'panel'].includes(cleanSource)) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Parameter source harus bot atau panel.',
      };
    }

    if (!['out', 'err', 'all'].includes(cleanType)) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Parameter type harus out, err, atau all.',
      };
    }

    const paths = await resolveLogFiles(cleanSource);
    const targetTypes = cleanType === 'all' ? ['out', 'err'] : [cleanType];
    const extraSecrets = extraSecretsFn();
    const collected = [];
    let anyTruncated = false;

    for (const logType of targetTypes) {
      const filePath = paths[logType];
      const chunk = await readTailChunk(filePath, MAX_LOG_TAIL_BYTES);
      if (chunk.truncated) anyTruncated = true;
      if (!chunk.text) continue;

      const fallbackIso = chunk.mtimeMs ? new Date(chunk.mtimeMs).toISOString() : null;
      const rawLines = chunk.text.split(/\r?\n/);
      for (const rawLine of rawLines) {
        if (!rawLine) continue;
        const safeLine = redactSecrets(rawLine, extraSecrets);
        collected.push({
          source: cleanSource,
          type: logType,
          ts: extractTimestamp(safeLine, fallbackIso),
          line: safeLine,
        });
      }
    }

    if (targetTypes.length > 1) {
      collected.sort((a, b) => {
        if (!a.ts || !b.ts) return 0;
        return a.ts.localeCompare(b.ts);
      });
    }

    const sliced = collected.slice(-lineLimit);
    return {
      ok: true,
      data: {
        source: cleanSource,
        type: cleanType,
        lines: sliced,
        truncated: anyTruncated,
      },
    };
  }

  async function streamLogs(req, res, { source = 'all', type = 'all', tail = 30 } = {}) {
    const cleanSource = String(source || 'all').trim().toLowerCase();
    const cleanType = String(type || 'all').trim().toLowerCase();
    const tailCount = Math.min(Math.max(Number.parseInt(tail, 10) || 0, 0), 200);

    const sources = cleanSource === 'all' ? ['bot', 'panel'] : ['bot', 'panel'].includes(cleanSource) ? [cleanSource] : ['bot'];
    const types = cleanType === 'all' ? ['out', 'err'] : ['out', 'err'].includes(cleanType) ? [cleanType] : ['out', 'err'];

    applySecurityHeaders(res, { isApi: true, includeCsp: false });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (eventName, payloadObj) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(payloadObj)}\n\n`);
      } catch {
        // ignore closed stream
      }
    };

    const watchedFiles = [];
    for (const s of sources) {
      const paths = await resolveLogFiles(s);
      for (const t of types) {
        watchedFiles.push({
          source: s,
          type: t,
          filePath: path.resolve(paths[t]),
          offset: 0,
          remainder: '',
        });
      }
    }

    // Kirim initial tail sesuai permintaan
    const extraSecrets = extraSecretsFn();
    for (const item of watchedFiles) {
      const chunk = await readTailChunk(item.filePath, MAX_LOG_TAIL_BYTES);
      item.offset = chunk.size;
      if (tailCount > 0 && chunk.text) {
        const fallbackIso = chunk.mtimeMs ? new Date(chunk.mtimeMs).toISOString() : new Date().toISOString();
        const initialLines = chunk.text.split(/\r?\n/).filter(Boolean).slice(-tailCount);
        for (const rawLine of initialLines) {
          const safeLine = redactSecrets(rawLine, extraSecrets);
          writeEvent('log', {
            source: item.source,
            type: item.type,
            ts: extractTimestamp(safeLine, fallbackIso),
            line: safeLine,
          });
        }
      }
    }

    writeEvent('ping', { ts: new Date().toISOString() });

    let reading = false;
    let closed = false;

    const readNewBytes = async () => {
      if (closed || reading || res.writableEnded) return;
      reading = true;
      try {
        const secretsNow = extraSecretsFn();
        for (const item of watchedFiles) {
          let stat;
          try {
            stat = await fsp.stat(item.filePath);
          } catch (err) {
            if (err?.code === 'ENOENT') {
              item.offset = 0;
              item.remainder = '';
            }
            continue;
          }

          if (stat.size < item.offset) {
            // File ter-truncate atau rotasi
            item.offset = 0;
            item.remainder = '';
          }

          if (stat.size === item.offset) continue;

          const startOffset =
            stat.size - item.offset > MAX_LOG_TAIL_BYTES
              ? stat.size - MAX_LOG_TAIL_BYTES
              : item.offset;
          const bytesToRead = stat.size - startOffset;
          if (bytesToRead <= 0) continue;

          const buf = Buffer.alloc(bytesToRead);
          const fh = await fsp.open(item.filePath, 'r');
          try {
            await fh.read(buf, 0, bytesToRead, startOffset);
          } finally {
            await fh.close();
          }
          item.offset = stat.size;

          const combined = item.remainder + buf.toString('utf8');
          const parts = combined.split(/\r?\n/);
          item.remainder = parts.pop() || '';

          const fallbackIso = new Date(stat.mtimeMs).toISOString();
          for (const rawLine of parts) {
            if (!rawLine) continue;
            const safeLine = redactSecrets(rawLine, secretsNow);
            writeEvent('log', {
              source: item.source,
              type: item.type,
              ts: extractTimestamp(safeLine, fallbackIso),
              line: safeLine,
            });
          }
        }
      } finally {
        reading = false;
      }
    };

    const watchers = [];
    const watchedDirs = new Set(watchedFiles.map((f) => path.dirname(f.filePath)));
    for (const dir of watchedDirs) {
      try {
        await fsp.mkdir(dir, { recursive: true });
        const watcher = fs.watch(dir, () => {
          readNewBytes().catch(() => {});
        });
        watcher.on('error', () => {});
        watchers.push(watcher);
      } catch {
        // Fallback ke polling interval saja
      }
    }

    const pollTimer = setInterval(() => {
      readNewBytes().catch(() => {});
    }, LOG_POLL_INTERVAL_MS);
    pollTimer.unref?.();

    const pingTimer = setInterval(() => {
      writeEvent('ping', { ts: new Date().toISOString() });
    }, SSE_PING_INTERVAL_MS);
    pingTimer.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeSseStreams.delete(streamHandle);
      clearInterval(pollTimer);
      clearInterval(pingTimer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    };

    const streamHandle = { close: cleanup };
    activeSseStreams.add(streamHandle);

    req.once('close', cleanup);
    res.once('close', cleanup);
  }

  async function shutdown() {
    for (const stream of [...activeSseStreams]) {
      stream.close();
    }
    activeSseStreams.clear();
    if (isManagedChildAlive()) {
      await stopLocalChild().catch(() => {});
    }
  }

  return {
    getStatus,
    controlBot,
    readLogs,
    streamLogs,
    shutdown,
  };
}
