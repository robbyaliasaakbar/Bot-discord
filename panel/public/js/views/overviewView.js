import { apiGet, apiPost } from '../api.js';
import {
  clear,
  el,
  formatDurationSeconds,
  formatMsClock,
  formatTimeOnly,
  formatTimestamp,
  isSnowflake,
  mount,
} from '../dom.js';
import {
  closeActiveLogStream,
  registerActiveLogStream,
  setOverviewState,
} from '../state.js';
import { icon } from '../components/icons.js';
import { confirmDialog } from '../components/modal.js';
import { toastError, toastInfo, toastSuccess } from '../components/toast.js';

const MAX_LOG_LINES = 500;

function createStatusPill(bot) {
  if (!bot?.online) {
    return el(
      'span',
      { className: 'status-pill is-offline' },
      el('span', { className: 'status-glyph' }),
      'OFFLINE'
    );
  }
  if (!bot.discordReady) {
    return el(
      'span',
      { className: 'status-pill is-connecting' },
      el('span', { className: 'status-glyph' }),
      'CONNECTING'
    );
  }
  return el(
    'span',
    { className: 'status-pill is-online' },
    el('span', { className: 'status-glyph' }),
    'ONLINE'
  );
}

export function mountOverviewView(container) {
  let destroyed = false;
  let overviewData = null;
  let musicState = { botOnline: false, sessions: [] };
  let auditEntries = [];

  // Live Log Console State
  let logBuffer = [];
  const logDedupeKeys = [];
  const logDedupeSet = new Set();
  let logFilterSource = 'all';
  let logFilterType = 'all';
  let logFilterQuery = '';
  let logAutoScroll = true;
  let logWrap = true;
  let logPaused = false;
  let sseStatusText = 'MENGHUBUNGKAN';

  let pollTimer = null;
  const volumeTimers = new Map();

  // Root slots
  const root = el('div');
  const heroSlot = el('div', { className: 'mb-4' });
  const kpiSlot = el('div', { className: 'kpi-grid' });
  const middleGrid = el('div', { className: 'editorial-split-grid mb-5' });
  const musicSlot = el('div');
  const maintenanceSlot = el('div');
  const consoleSlot = el('div', { className: 'mb-5' });
  const auditSlot = el('div');

  const logViewportEl = el('div', { className: 'log-console-viewport is-wrap' });
  const sseBadgeEl = el('span', { className: 'badge' }, sseStatusText);

  function addLogEntry(entry) {
    if (!entry || typeof entry.line !== 'string') return;
    const key = `${entry.source || 'bot'}|${entry.type || 'out'}|${entry.ts || ''}|${entry.line}`;
    if (logDedupeSet.has(key)) return;

    logDedupeSet.add(key);
    logDedupeKeys.push(key);
    if (logDedupeKeys.length > 900) {
      const evicted = logDedupeKeys.shift();
      if (evicted) logDedupeSet.delete(evicted);
    }

    logBuffer.push({
      source: entry.source || 'bot',
      type: entry.type === 'err' ? 'err' : 'out',
      ts: entry.ts || new Date().toISOString(),
      line: entry.line,
    });
    if (logBuffer.length > MAX_LOG_LINES) {
      logBuffer.splice(0, logBuffer.length - MAX_LOG_LINES);
    }
  }

  function renderLogLines() {
    const q = logFilterQuery.trim().toLowerCase();
    const filtered = logBuffer.filter((item) => {
      if (logFilterSource !== 'all' && item.source !== logFilterSource) return false;
      if (logFilterType !== 'all' && item.type !== logFilterType) return false;
      if (q && !item.line.toLowerCase().includes(q) && !item.source.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    logViewportEl.className = logWrap
      ? 'log-console-viewport is-wrap'
      : 'log-console-viewport is-nowrap';

    if (filtered.length === 0) {
      mount(
        logViewportEl,
        el(
          'div',
          { className: 'log-console-empty' },
          logBuffer.length === 0
            ? 'Belum ada baris log yang diterima dari proses bot maupun panel.'
            : 'Tidak ada baris log yang cocok dengan filter aktif.'
        )
      );
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of filtered) {
      const isErr = item.type === 'err';
      fragment.appendChild(
        el(
          'div',
          { className: isErr ? 'log-line is-err' : 'log-line' },
          el('span', { className: 'log-ts' }, formatTimeOnly(item.ts)),
          el('span', { className: 'log-src' }, item.source),
          el('span', { className: 'log-type-badge' }, isErr ? 'ERR' : 'OUT'),
          el('span', { className: 'log-line-text' }, item.line)
        )
      );
    }

    clear(logViewportEl);
    logViewportEl.appendChild(fragment);
    if (logAutoScroll && !logPaused) {
      logViewportEl.scrollTop = logViewportEl.scrollHeight;
    }
  }

  function updateSseBadge(label, isOffline = false) {
    sseStatusText = label;
    sseBadgeEl.textContent = label;
    sseBadgeEl.className = isOffline ? 'badge badge-crimson-solid' : 'badge badge-solid';
  }

  function connectLogStream() {
    closeActiveLogStream();
    if (destroyed) return;

    updateSseBadge('MENGHUBUNGKAN');
    const es = new EventSource('/api/logs/stream?source=all&type=all&tail=60');
    registerActiveLogStream(es);

    es.addEventListener('open', () => {
      if (!destroyed) updateSseBadge(logPaused ? 'DIJEDA' : 'LIVE SSE');
    });

    es.addEventListener('ping', () => {
      if (!destroyed && !logPaused) updateSseBadge('LIVE SSE');
    });

    es.addEventListener('log', (ev) => {
      if (destroyed) return;
      try {
        const entry = JSON.parse(ev.data);
        addLogEntry(entry);
        if (!logPaused) {
          renderLogLines();
        }
      } catch {
        // ignore invalid payload
      }
    });

    es.onerror = () => {
      if (!destroyed) {
        updateSseBadge('RECONNECTING', true);
      }
    };
  }

  async function fetchBackfillLogs() {
    try {
      const targetSources = logFilterSource === 'all' ? ['bot', 'panel'] : [logFilterSource];
      const responses = await Promise.all(
        targetSources.map((src) =>
          apiGet(
            `/api/logs?source=${encodeURIComponent(src)}&type=${encodeURIComponent(logFilterType)}&lines=200`
          )
        )
      );
      if (destroyed) return;

      const merged = [];
      for (const res of responses) {
        if (Array.isArray(res?.lines)) {
          merged.push(...res.lines);
        }
      }
      merged.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
      for (const item of merged.slice(-MAX_LOG_LINES)) {
        addLogEntry(item);
      }
      renderLogLines();
    } catch (err) {
      toastError(err.message);
    }
  }

  async function handleBotAction(action) {
    const activeMusic = Number(overviewData?.musicActiveGuilds || 0);
    const labelMap = {
      start: 'Nyalakan Bot Discord',
      restart: 'Restart Bot Discord',
      stop: 'Hentikan Bot Discord',
    };
    const extraWarning =
      (action === 'stop' || action === 'restart') && activeMusic > 0
        ? `Peringatan: saat ini ada ${activeMusic} server dengan sesi musik aktif yang akan langsung terputus.`
        : '';

    const ok = await confirmDialog({
      eyebrow: 'KONTROL PROSES BOT',
      title: labelMap[action] || action,
      message: `Konfirmasi menjalankan perintah ${action} pada proses discord-ai-bot?`,
      extraWarning,
      confirmLabel: action === 'stop' ? 'Ya, Hentikan Bot' : `Ya, ${action.toUpperCase()}`,
      danger: action === 'stop',
    });
    if (!ok) return;

    try {
      const res = await apiPost(`/api/system/bot/${action}`, { confirm: true });
      toastSuccess(`Perintah ${action} berhasil dijalankan (driver: ${res.driver || 'ok'}).`);
      await loadOverviewAndMusic();
    } catch (err) {
      toastError(err.message);
    }
  }

  async function handleMusicAction(guildId, payload) {
    try {
      await apiPost(`/api/runtime/music/${encodeURIComponent(guildId)}/action`, payload);
      await loadMusicOnly();
    } catch (err) {
      toastError(err.message);
    }
  }

  function renderHeroAndKpi() {
    if (!overviewData) {
      mount(heroSlot, el('div', { className: 'paper-card muted-text' }, 'Memuat telemetri bot…'));
      mount(kpiSlot);
      return;
    }

    const { bot, panel, files, musicActiveGuilds } = overviewData;

    const controlButtons = el(
      'div',
      { className: 'flex-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          disabled: bot.online,
          onClick: () => handleBotAction('start'),
        },
        icon('play', 14),
        'Start'
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm',
          onClick: () => handleBotAction('restart'),
        },
        icon('refresh', 14),
        'Restart'
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          disabled: !bot.online,
          onClick: () => handleBotAction('stop'),
        },
        icon('stop', 14),
        'Stop'
      )
    );

    mount(
      heroSlot,
      el(
        'div',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'flex-between' },
          el(
            'div',
            null,
            el(
              'div',
              { className: 'flex-row mb-2' },
              createStatusPill(bot),
              el('span', { className: 'badge mono' }, `DRIVER: ${bot.runtimeDriver || 'offline'}`),
              bot.pid ? el('span', { className: 'badge mono' }, `PID ${bot.pid}`) : null,
              musicActiveGuilds > 0
                ? el('span', { className: 'badge badge-solid mono' }, `${musicActiveGuilds} MUSIK AKTIF`)
                : null
            ),
            el(
              'h2',
              { className: 'section-title' },
              bot.online
                ? `${bot.tag || 'Aisyah Bot'} — Terhubung ke Discord`
                : 'Bot Discord Sedang Offline'
            ),
            el(
              'p',
              { className: 'muted-text mt-2' },
              bot.online
                ? `Bot ID ${bot.userId || '—'} · ${bot.guildCount} server aktif · Perubahan Prompt, Memory, Permissions, dan Settings langsung aktif tanpa restart.`
                : 'IPC socket tidak aktif. Anda tetap bisa menyunting Prompt, Memory, Permissions, Settings, dan .env secara aman; jalankan Start saat siap.'
            )
          ),
          controlButtons
        )
      )
    );

    mount(
      kpiSlot,
      el(
        'div',
        { className: 'kpi-card' },
        el('span', { className: 'kpi-label' }, 'Latensi & Guild'),
        el('span', { className: 'kpi-value' }, bot.online && bot.pingMs !== null ? `${bot.pingMs} ms` : 'OFFLINE'),
        el('span', { className: 'kpi-sub' }, `${bot.guildCount ?? 0} server Discord`)
      ),
      el(
        'div',
        { className: 'kpi-card' },
        el('span', { className: 'kpi-label' }, 'Uptime Bot / Panel'),
        el('span', { className: 'kpi-value' }, formatDurationSeconds(bot.uptimeSeconds)),
        el('span', { className: 'kpi-sub mono' }, `Panel ${formatDurationSeconds(panel.uptimeSeconds)}`)
      ),
      el(
        'div',
        { className: 'kpi-card' },
        el('span', { className: 'kpi-label' }, 'Memori RSS'),
        el('span', { className: 'kpi-value' }, `${bot.memoryRssMb ?? 0} MB`),
        el('span', { className: 'kpi-sub mono' }, `Panel ${panel.memoryRssMb} MB · ${panel.nodeVersion}`)
      ),
      el(
        'div',
        { className: 'kpi-card' },
        el('span', { className: 'kpi-label' }, 'Naskah & Memori'),
        el('span', { className: 'kpi-value' }, `${files.memory?.profiles ?? 0} / ${files.memory?.entries ?? 0}`),
        el('span', { className: 'kpi-sub' }, `Profil / Catatan · Prompt ${files.prompt?.source || 'fallback'}`)
      )
    );
  }

  function renderMusicWidget() {
    const head = el(
      'div',
      { className: 'paper-card-head' },
      el(
        'div',
        null,
        el('h2', { className: 'section-title' }, 'Pemutar Musik Live'),
        el('p', { className: 'muted-text' }, 'Kontrol playback, volume, loop, dan antrean aktif per server.')
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-xs',
          onClick: () => loadMusicOnly(true),
        },
        icon('refresh', 13),
        'Segarkan'
      )
    );

    if (!musicState.botOnline) {
      mount(
        musicSlot,
        el(
          'section',
          { className: 'paper-card' },
          head,
          el(
            'div',
            { className: 'linen-card muted-text' },
            'Pemutar musik tidak tersedia karena proses bot sedang offline.'
          )
        )
      );
      return;
    }

    if (!musicState.sessions || musicState.sessions.length === 0) {
      mount(
        musicSlot,
        el(
          'section',
          { className: 'paper-card' },
          head,
          el(
            'div',
            { className: 'linen-card muted-text' },
            'Belum ada lagu yang sedang diputar di server mana pun saat ini.'
          )
        )
      );
      return;
    }

    const sessionNodes = musicState.sessions.map((s) => {
      const track = s.currentTrack;
      const durationMs = track?.durationMs || 0;
      const elapsedMs = track?.elapsedMs || 0;
      const pct = durationMs > 0 ? Math.min(100, Math.round((elapsedMs / durationMs) * 100)) : 0;

      const volValueLabel = el('span', { className: 'mono' }, `${s.volume ?? 100}%`);
      const volSlider = el('input', {
        type: 'range',
        min: '0',
        max: '150',
        value: String(s.volume ?? 100),
        className: 'atelier-range',
        'aria-label': `Volume ${s.guildName}`,
      });

      volSlider.addEventListener('input', () => {
        volValueLabel.textContent = `${volSlider.value}%`;
        const prevTimer = volumeTimers.get(s.guildId);
        if (prevTimer) clearTimeout(prevTimer);
        const t = setTimeout(() => {
          handleMusicAction(s.guildId, {
            action: 'set_volume',
            volume: Number.parseInt(volSlider.value, 10),
          });
        }, 260);
        volumeTimers.set(s.guildId, t);
      });

      const loopSelect = el(
        'select',
        {
          'aria-label': `Mode loop ${s.guildName}`,
          onChange: () => {
            handleMusicAction(s.guildId, {
              action: 'set_loop',
              mode: loopSelect.value,
            });
          },
        },
        el('option', { value: 'off', selected: s.loopMode === 'off' }, 'Loop: Off'),
        el('option', { value: 'track', selected: s.loopMode === 'track' }, 'Loop: Lagu'),
        el('option', { value: 'queue', selected: s.loopMode === 'queue' }, 'Loop: Queue')
      );

      return el(
        'div',
        { className: 'music-session-card' },
        el(
          'div',
          { className: 'flex-between' },
          el(
            'div',
            null,
            el('div', { className: 'flex-row' }, el('strong', null, s.guildName || s.guildId), el('span', { className: s.paused ? 'badge' : 'badge badge-solid' }, s.paused ? 'DIJEDA' : 'DIPUTAR')),
            el('div', { className: 'muted-text mono' }, `Guild ID: ${s.guildId}`)
          ),
          el('span', { className: 'badge mono' }, `${s.totalQueued || 0} ANTREAN`)
        ),
        track
          ? el(
              'div',
              { className: 'mt-3' },
              el('div', { className: 'card-title' }, track.title),
              el(
                'div',
                { className: 'muted-text flex-between mt-2 mb-2' },
                el('span', null, [track.author, track.requestedBy ? `Diminta: ${track.requestedBy}` : ''].filter(Boolean).join(' · ') || 'Stream aktif'),
                el('span', { className: 'mono' }, `${formatMsClock(elapsedMs)} / ${track.durationText || formatMsClock(durationMs)}`)
              ),
              el('progress', {
                className: 'atelier-progress',
                value: String(pct),
                max: '100',
              })
            )
          : null,
        el(
          'div',
          { className: 'music-controls-row' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => handleMusicAction(s.guildId, { action: s.paused ? 'resume' : 'pause' }),
            },
            icon(s.paused ? 'play' : 'pause', 14),
            s.paused ? 'Lanjut' : 'Jeda'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => handleMusicAction(s.guildId, { action: 'skip' }),
            },
            icon('skip', 14),
            'Skip'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger-outline btn-sm',
              onClick: () => handleMusicAction(s.guildId, { action: 'stop' }),
            },
            icon('stop', 14),
            'Stop'
          ),
          el('div', null, loopSelect)
        ),
        el(
          'div',
          { className: 'music-volume-wrap' },
          el('span', { className: 'label-nippo' }, 'Volume'),
          volSlider,
          volValueLabel
        ),
        Array.isArray(s.queue) && s.queue.length > 0
          ? el(
              'ol',
              { className: 'music-queue-list' },
              ...s.queue.slice(0, 6).map((q) =>
                el(
                  'li',
                  null,
                  `${q.title} `,
                  el('span', { className: 'muted-text mono' }, `(${q.durationText || '—'})`)
                )
              )
            )
          : null
      );
    });

    mount(musicSlot, el('section', { className: 'paper-card' }, head, ...sessionNodes));
  }

  function renderMaintenanceWidget() {
    const channelIdInput = el('input', {
      type: 'text',
      className: 'mono',
      placeholder: 'Channel ID opsional (kosong = semua)',
    });

    const userIdInput = el('input', {
      type: 'text',
      className: 'mono',
      placeholder: 'User ID opsional (kosong = semua)',
    });

    const clearHistoryBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm',
        onClick: async () => {
          const cid = channelIdInput.value.trim();
          if (cid && !isSnowflake(cid)) {
            toastError('Channel ID harus 17–20 digit angka atau dikosongkan.');
            return;
          }
          const ok = await confirmDialog({
            eyebrow: 'PEMELIHARAAN RUNTIME',
            title: 'Bersihkan Riwayat Percakapan?',
            message: cid
              ? `Hapus riwayat chat aktif bot di channel ${cid}.`
              : 'Hapus seluruh riwayat chat aktif sementara di RAM bot.',
            confirmLabel: 'Bersihkan Riwayat',
          });
          if (!ok) return;
          try {
            const res = await apiPost('/api/runtime/history/clear', cid ? { channelId: cid } : {});
            toastSuccess(`Berhasil membersihkan ${res.clearedCount ?? 0} riwayat channel.`);
            channelIdInput.value = '';
          } catch (err) {
            toastError(err.message);
          }
        },
      },
      icon('trash', 14),
      'Bersihkan Riwayat Chat'
    );

    const clearCooldownBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm',
        onClick: async () => {
          const uid = userIdInput.value.trim();
          if (uid && !isSnowflake(uid)) {
            toastError('User ID harus 17–20 digit angka atau dikosongkan.');
            return;
          }
          try {
            const res = await apiPost('/api/runtime/image-cooldown/clear', uid ? { userId: uid } : {});
            toastSuccess(
              uid
                ? `Cooldown gambar untuk ${uid} telah direset.`
                : `Cooldown gambar direset (${res.clearedCount ?? 'semua'} entri).`
            );
            userIdInput.value = '';
          } catch (err) {
            toastError(err.message);
          }
        },
      },
      icon('refresh', 14),
      'Reset Cooldown Gambar'
    );

    mount(
      maintenanceSlot,
      el(
        'section',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el(
            'div',
            null,
            el('h2', { className: 'section-title' }, 'Pemeliharaan Cepat'),
            el('p', { className: 'muted-text' }, 'Operasi langsung ke RAM bot melalui IPC lokal.')
          )
        ),
        el(
          'div',
          { className: 'form-stack' },
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Riwayat Percakapan Channel'),
            el('div', { className: 'input-row' }, channelIdInput, clearHistoryBtn),
            el('p', { className: 'field-help' }, 'Kosongkan input untuk menghapus memori konteks percakapan di seluruh channel.')
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Cooldown Generate / Edit Gambar'),
            el('div', { className: 'input-row' }, userIdInput, clearCooldownBtn),
            el('p', { className: 'field-help' }, 'Kosongkan input untuk mereset antrean cooldown gambar seluruh member.')
          )
        )
      )
    );
  }

  function renderConsoleSection() {
    const sourceSel = el(
      'select',
      {
        className: 'log-console-select',
        'aria-label': 'Filter sumber log',
        onChange: () => {
          logFilterSource = sourceSel.value;
          renderLogLines();
        },
      },
      el('option', { value: 'all', selected: logFilterSource === 'all' }, 'Sumber: Semua'),
      el('option', { value: 'bot', selected: logFilterSource === 'bot' }, 'Sumber: Bot'),
      el('option', { value: 'panel', selected: logFilterSource === 'panel' }, 'Sumber: Panel')
    );

    const typeSel = el(
      'select',
      {
        className: 'log-console-select',
        'aria-label': 'Filter tipe log',
        onChange: () => {
          logFilterType = typeSel.value;
          renderLogLines();
        },
      },
      el('option', { value: 'all', selected: logFilterType === 'all' }, 'Tipe: Semua'),
      el('option', { value: 'out', selected: logFilterType === 'out' }, 'stdout'),
      el('option', { value: 'err', selected: logFilterType === 'err' }, 'stderr [ERR]')
    );

    const searchInput = el('input', {
      type: 'search',
      className: 'log-console-search',
      value: logFilterQuery,
      placeholder: 'Cari baris log…',
      onInput: () => {
        logFilterQuery = searchInput.value;
        renderLogLines();
      },
    });

    const wrapBtn = el(
      'button',
      {
        type: 'button',
        className: logWrap ? 'log-console-btn is-active' : 'log-console-btn',
        onClick: () => {
          logWrap = !logWrap;
          wrapBtn.className = logWrap ? 'log-console-btn is-active' : 'log-console-btn';
          renderLogLines();
        },
      },
      'Wrap'
    );

    const autoScrollBtn = el(
      'button',
      {
        type: 'button',
        className: logAutoScroll ? 'log-console-btn is-active' : 'log-console-btn',
        onClick: () => {
          logAutoScroll = !logAutoScroll;
          autoScrollBtn.className = logAutoScroll ? 'log-console-btn is-active' : 'log-console-btn';
          renderLogLines();
        },
      },
      'Auto-Scroll'
    );

    const pauseBtn = el(
      'button',
      {
        type: 'button',
        className: logPaused ? 'log-console-btn is-active' : 'log-console-btn',
        onClick: () => {
          logPaused = !logPaused;
          pauseBtn.className = logPaused ? 'log-console-btn is-active' : 'log-console-btn';
          pauseBtn.textContent = logPaused ? 'Lanjut Stream' : 'Jeda Stream';
          updateSseBadge(logPaused ? 'DIJEDA' : 'LIVE SSE');
          if (!logPaused) renderLogLines();
        },
      },
      logPaused ? 'Lanjut Stream' : 'Jeda Stream'
    );

    const backfillBtn = el(
      'button',
      {
        type: 'button',
        className: 'log-console-btn',
        onClick: () => fetchBackfillLogs(),
      },
      'Muat 200 Baris'
    );

    const clearBtn = el(
      'button',
      {
        type: 'button',
        className: 'log-console-btn',
        onClick: () => {
          logBuffer = [];
          logDedupeKeys.length = 0;
          logDedupeSet.clear();
          renderLogLines();
        },
      },
      'Bersihkan'
    );

    mount(
      consoleSlot,
      el(
        'section',
        { className: 'log-console-shell', 'aria-label': 'Live Log Console' },
        el(
          'div',
          { className: 'log-console-toolbar' },
          el(
            'div',
            { className: 'flex-row' },
            el('span', { className: 'label-nippo' }, 'LIVE LOG CONSOLE (MAX 500 BARIS)'),
            sseBadgeEl
          ),
          el(
            'div',
            { className: 'log-console-filters' },
            sourceSel,
            typeSel,
            searchInput,
            wrapBtn,
            autoScrollBtn,
            pauseBtn,
            backfillBtn,
            clearBtn
          )
        ),
        logViewportEl
      )
    );
    renderLogLines();
  }

  function renderAuditSection() {
    const head = el(
      'div',
      { className: 'paper-card-head' },
      el(
        'div',
        null,
        el('h2', { className: 'section-title' }, 'Aktivitas Audit Terbaru'),
        el('p', { className: 'muted-text' }, 'Catatan mutasi penting yang tersimpan di panel-audit.log.')
      )
    );

    if (!auditEntries || auditEntries.length === 0) {
      mount(
        auditSlot,
        el('section', { className: 'paper-card' }, head, el('p', { className: 'muted-text' }, 'Belum ada log audit.'))
      );
      return;
    }

    const rows = auditEntries.slice(0, 12).map((entry) =>
      el(
        'tr',
        null,
        el('td', { className: 'mono' }, formatTimestamp(entry.ts)),
        el('td', { className: 'mono' }, entry.action || '—'),
        el('td', { className: 'mono' }, entry.target || '—'),
        el(
          'td',
          null,
          el(
            'span',
            { className: entry.status === 'ok' ? 'badge badge-solid' : 'badge badge-crimson-outline' },
            entry.status || 'ok'
          )
        )
      )
    );

    mount(
      auditSlot,
      el(
        'section',
        { className: 'paper-card' },
        head,
        el(
          'div',
          { className: 'matrix-table-wrap' },
          el(
            'table',
            { className: 'atelier-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, 'Waktu'),
                el('th', null, 'Aksi'),
                el('th', null, 'Target'),
                el('th', null, 'Status')
              )
            ),
            el('tbody', null, ...rows)
          )
        )
      )
    );
  }

  async function loadMusicOnly(notifyOnOffline = false) {
    try {
      const data = await apiGet('/api/runtime/music');
      if (destroyed) return;
      musicState = { botOnline: Boolean(data.botOnline), sessions: data.sessions || [] };
      renderMusicWidget();
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        musicState = { botOnline: false, sessions: [] };
        renderMusicWidget();
        if (notifyOnOffline) toastInfo('Bot sedang offline.');
        return;
      }
      toastError(err.message);
    }
  }

  async function loadOverviewAndMusic() {
    try {
      const [ov, auditRes] = await Promise.all([
        apiGet('/api/system/overview'),
        apiGet('/api/system/audit?limit=12').catch(() => ({ entries: [] })),
      ]);
      if (destroyed) return;
      overviewData = ov;
      setOverviewState(ov);
      auditEntries = auditRes.entries || [];
      renderHeroAndKpi();
      renderAuditSection();
      await loadMusicOnly(false);
    } catch (err) {
      if (!destroyed && err.status !== 401) {
        toastError(err.message);
      }
    }
  }

  mount(
    root,
    el(
      'header',
      { className: 'page-header' },
      el(
        'div',
        { className: 'page-header-copy' },
        el('p', { className: 'eyebrow-pill' }, '01 / TELEMETRI & KENDALI'),
        el('h1', { className: 'page-title' }, 'OVERVIEW SISTEM'),
        el(
          'p',
          { className: 'editorial-lead mt-2' },
          'Pantau kesehatan proses Aisyah, kendalikan pemutar musik live, dan awasi stream log secara real-time.'
        )
      ),
      el(
        'div',
        { className: 'page-header-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            onClick: () => loadOverviewAndMusic(),
          },
          icon('refresh', 14),
          'Segarkan Semua'
        )
      )
    ),
    heroSlot,
    kpiSlot,
    middleGrid,
    consoleSlot,
    auditSlot
  );

  mount(middleGrid, musicSlot, maintenanceSlot);
  mount(container, root);

  renderMaintenanceWidget();
  renderConsoleSection();
  loadOverviewAndMusic();
  fetchBackfillLogs();
  connectLogStream();

  pollTimer = setInterval(() => {
    if (!destroyed) loadOverviewAndMusic();
  }, 15_000);

  return () => {
    destroyed = true;
    if (pollTimer) clearInterval(pollTimer);
    for (const t of volumeTimers.values()) clearTimeout(t);
    volumeTimers.clear();
    closeActiveLogStream();
  };
}
