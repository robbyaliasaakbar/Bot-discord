import { apiGet } from '../api.js';
import { el, initialsFromName, isSnowflake, mount } from '../dom.js';
import { icon } from './icons.js';

const discoveryCache = {
  guildsLoadedAt: 0,
  guilds: [],
  botOffline: false,
  resourcesByGuild: new Map(),
};

export function invalidateDiscordCache() {
  discoveryCache.guildsLoadedAt = 0;
  discoveryCache.guilds = [];
  discoveryCache.botOffline = false;
  discoveryCache.resourcesByGuild.clear();
}

export async function fetchGuildsSafe({ force = false } = {}) {
  const now = Date.now();
  if (!force && discoveryCache.guildsLoadedAt > 0 && now - discoveryCache.guildsLoadedAt < 20_000) {
    return { botOnline: !discoveryCache.botOffline, guilds: discoveryCache.guilds };
  }

  try {
    const res = await apiGet('/api/discord/guilds');
    discoveryCache.guilds = Array.isArray(res.guilds) ? res.guilds : [];
    discoveryCache.botOffline = false;
    discoveryCache.guildsLoadedAt = now;
    return { botOnline: true, guilds: discoveryCache.guilds };
  } catch (err) {
    if (err.status === 503 || err.code === 'BOT_OFFLINE') {
      discoveryCache.botOffline = true;
      discoveryCache.guildsLoadedAt = now;
      return { botOnline: false, guilds: [] };
    }
    throw err;
  }
}

export async function fetchGuildResourcesSafe(guildId, { force = false } = {}) {
  if (!guildId) return { botOnline: true, channels: [], roles: [] };
  const cached = discoveryCache.resourcesByGuild.get(guildId);
  if (!force && cached && Date.now() - cached.ts < 20_000) {
    return { botOnline: true, ...cached.data };
  }
  try {
    const res = await apiGet(`/api/discord/guilds/${encodeURIComponent(guildId)}/resources`);
    discoveryCache.resourcesByGuild.set(guildId, { ts: Date.now(), data: res });
    return { botOnline: true, ...res };
  } catch (err) {
    if (err.status === 503 || err.code === 'BOT_OFFLINE') {
      return { botOnline: false, channels: [], roles: [] };
    }
    throw err;
  }
}

/**
 * Mengambil peta metadata member (userId -> { userId, username, displayName }) lintas guild bila bot online.
 * Tidak melempar error bila bot offline.
 */
export async function resolveMembersMap(userIds = []) {
  const cleanIds = [...new Set(userIds.map((id) => String(id || '').trim()).filter(isSnowflake))];
  const map = new Map();
  if (cleanIds.length === 0) return map;

  try {
    const { botOnline, guilds } = await fetchGuildsSafe();
    if (!botOnline || guilds.length === 0) return map;

    for (const g of guilds) {
      const missing = cleanIds.filter((id) => !map.has(id));
      if (missing.length === 0) break;
      const chunk = missing.slice(0, 50).join(',');
      const res = await apiGet(
        `/api/discord/guilds/${encodeURIComponent(g.id)}/members?ids=${encodeURIComponent(chunk)}&limit=50`
      ).catch(() => null);
      for (const m of res?.members || []) {
        map.set(String(m.userId), m);
      }
    }
  } catch {
    // Graceful fallback
  }
  return map;
}

/**
 * Mengambil peta metadata channel (channelId -> { id, name, type, guildName }) bila bot online.
 */
export async function resolveChannelsMap() {
  const map = new Map();
  try {
    const { botOnline, guilds } = await fetchGuildsSafe();
    if (!botOnline || guilds.length === 0) return map;
    for (const g of guilds) {
      const res = await fetchGuildResourcesSafe(g.id).catch(() => null);
      for (const ch of res?.channels || []) {
        map.set(String(ch.id), { ...ch, guildName: g.name });
      }
    }
  } catch {
    // Graceful fallback
  }
  return map;
}

/**
 * Dual-mode Channel Picker (bisa single atau multiple ID channel Discord).
 */
export function createChannelPicker({
  initialIds = [],
  multiple = true,
  label = 'Pilih Channel Discord',
  help = '',
  channelMap = null,
  onChange = () => {},
} = {}) {
  let selectedIds = [...new Set((initialIds || []).map((x) => String(x).trim()).filter(isSnowflake))];
  if (!multiple && selectedIds.length > 1) {
    selectedIds = [selectedIds[0]];
  }

  const localChannelNames = new Map(channelMap || []);
  const root = el('div', { className: 'picker-box' });
  const liveWrap = el('div', { className: 'mb-2' });
  const chipsWrap = el('div', { className: 'chip-list' });
  const errorLine = el('p', { className: 'field-error mt-2', hidden: true });

  const manualInput = el('input', {
    type: 'text',
    className: 'mono',
    placeholder: multiple
      ? 'Tempel ID channel 17-20 digit (pisah koma/spasi)…'
      : 'Masukkan ID channel 17-20 digit…',
  });

  function setError(msg) {
    if (!msg) {
      errorLine.hidden = true;
      errorLine.textContent = '';
    } else {
      errorLine.hidden = false;
      errorLine.textContent = msg;
    }
  }

  function addIds(rawList) {
    const tokens = String(rawList || '')
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;

    for (const id of tokens) {
      if (!isSnowflake(id)) {
        setError(`ID "${id}" tidak valid (wajib 17–20 digit angka).`);
        return;
      }
    }

    setError('');
    if (!multiple) {
      selectedIds = [tokens[0]];
    } else {
      const set = new Set(selectedIds);
      for (const id of tokens) set.add(id);
      selectedIds = [...set];
    }
    manualInput.value = '';
    renderChips();
    onChange([...selectedIds]);
  }

  function removeId(id) {
    selectedIds = selectedIds.filter((item) => item !== id);
    renderChips();
    onChange([...selectedIds]);
  }

  function renderChips() {
    if (selectedIds.length === 0) {
      mount(chipsWrap, el('span', { className: 'muted-text' }, 'Belum ada channel dipilih.'));
      return;
    }
    const nodes = selectedIds.map((id) => {
      const info = localChannelNames.get(id);
      const display = info ? `#${info.name}` : 'Channel';
      return el(
        'span',
        { className: 'chip-item' },
        el('span', null, display),
        el('span', { className: 'mono muted-text' }, id),
        el(
          'button',
          {
            type: 'button',
            className: 'chip-remove',
            'aria-label': `Hapus ${id}`,
            onClick: () => removeId(id),
          },
          '×'
        )
      );
    });
    mount(chipsWrap, ...nodes);
  }

  const addBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-sm',
      onClick: () => addIds(manualInput.value),
    },
    icon('plus', 14),
    'Tambah ID'
  );

  manualInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      addIds(manualInput.value);
    }
  });

  async function initLiveDiscovery() {
    try {
      const { botOnline, guilds } = await fetchGuildsSafe();
      if (!botOnline) {
        mount(
          liveWrap,
          el(
            'div',
            { className: 'flex-row muted-text' },
            el('span', { className: 'badge badge-crimson-outline' }, 'BOT OFFLINE'),
            el('span', null, 'Mode input manual ID Snowflake (17–20 digit) aktif.')
          )
        );
        return;
      }

      if (guilds.length === 0) {
        mount(liveWrap, el('p', { className: 'muted-text' }, 'Bot belum bergabung ke server mana pun.'));
        return;
      }

      const guildSelect = el(
        'select',
        null,
        ...guilds.map((g) => el('option', { value: g.id }, `${g.name} (${g.id})`))
      );
      const channelSelect = el('select', null, el('option', { value: '' }, 'Pilih channel…'));
      const pickBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            if (channelSelect.value) {
              addIds(channelSelect.value);
              channelSelect.value = '';
            }
          },
        },
        'Pilih'
      );

      async function loadGuildChannels(guildId) {
        const res = await fetchGuildResourcesSafe(guildId);
        const channels = (res.channels || []).filter((c) => c.type !== 'category');
        for (const c of channels) {
          localChannelNames.set(c.id, c);
        }
        mount(
          channelSelect,
          el('option', { value: '' }, channels.length ? 'Pilih channel dari server…' : 'Tidak ada channel'),
          ...channels.map((c) => {
            const cat = c.parentName ? ` · ${c.parentName}` : '';
            return el('option', { value: c.id }, `#${c.name} [${c.type}${cat}] (${c.id})`);
          })
        );
        renderChips();
      }

      guildSelect.addEventListener('change', () => {
        loadGuildChannels(guildSelect.value).catch(() => {});
      });

      mount(
        liveWrap,
        el('div', { className: 'two-col-grid' }, guildSelect, el('div', { className: 'input-row' }, channelSelect, pickBtn))
      );

      await loadGuildChannels(guilds[0].id);
    } catch {
      mount(
        liveWrap,
        el('p', { className: 'muted-text' }, 'Gagal memuat daftar channel live. Gunakan input ID manual.')
      );
    }
  }

  root.appendChild(el('div', { className: 'field-label mb-2' }, label));
  if (help) root.appendChild(el('p', { className: 'field-help mb-2' }, help));
  root.appendChild(liveWrap);
  root.appendChild(el('div', { className: 'input-row' }, manualInput, addBtn));
  root.appendChild(errorLine);
  root.appendChild(chipsWrap);

  renderChips();
  initLiveDiscovery();

  return {
    element: root,
    getValues: () => [...selectedIds],
    setValues: (ids) => {
      selectedIds = [...new Set((ids || []).map((x) => String(x).trim()).filter(isSnowflake))];
      renderChips();
    },
  };
}

/**
 * Dual-mode Member Picker (live search saat bot online + fallback manual Snowflake ID).
 */
export function createMemberPicker({
  initialUserId = '',
  label = 'Pilih Member Discord',
  buttonLabel = 'Gunakan User ID',
  onSelect = () => {},
} = {}) {
  const root = el('div', { className: 'picker-box' });
  const liveWrap = el('div', { className: 'mb-2' });
  const resultsWrap = el('div', { className: 'chip-list' });
  const errorLine = el('p', { className: 'field-error mt-2', hidden: true });

  const manualInput = el('input', {
    type: 'text',
    className: 'mono',
    value: initialUserId || '',
    placeholder: 'Masukkan User ID Discord (17–20 digit)…',
  });

  function triggerSelect(uid, memberMeta = null) {
    const clean = String(uid || '').trim();
    if (!isSnowflake(clean)) {
      errorLine.hidden = false;
      errorLine.textContent = 'User ID wajib berupa 17–20 digit angka Discord.';
      return;
    }
    errorLine.hidden = true;
    errorLine.textContent = '';
    manualInput.value = clean;
    onSelect(clean, memberMeta);
  }

  const useBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      onClick: () => triggerSelect(manualInput.value, null),
    },
    buttonLabel
  );

  manualInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      triggerSelect(manualInput.value, null);
    }
  });

  async function initLiveSearch() {
    try {
      const { botOnline, guilds } = await fetchGuildsSafe();
      if (!botOnline) {
        mount(
          liveWrap,
          el(
            'div',
            { className: 'flex-row muted-text' },
            el('span', { className: 'badge badge-crimson-outline' }, 'BOT OFFLINE'),
            el('span', null, 'Masukkan User ID Discord secara manual di bawah ini.')
          )
        );
        return;
      }

      if (guilds.length === 0) return;

      const guildSelect = el(
        'select',
        null,
        ...guilds.map((g) => el('option', { value: g.id }, g.name))
      );
      const searchInput = el('input', {
        type: 'search',
        placeholder: 'Cari username / display name member…',
      });
      const searchBtn = el(
        'button',
        { type: 'button', className: 'btn btn-sm' },
        icon('search', 14),
        'Cari'
      );

      async function runSearch() {
        const gid = guildSelect.value;
        const q = searchInput.value.trim();
        try {
          const res = await apiGet(
            `/api/discord/guilds/${encodeURIComponent(gid)}/members?q=${encodeURIComponent(q)}&limit=12`
          );
          const members = res.members || [];
          if (members.length === 0) {
            mount(resultsWrap, el('span', { className: 'muted-text' }, 'Member tidak ditemukan di cache/pencarian.'));
            return;
          }
          mount(
            resultsWrap,
            ...members.map((m) =>
              el(
                'button',
                {
                  type: 'button',
                  className: 'chip-item',
                  onClick: () => triggerSelect(m.userId, m),
                },
                el('span', { className: 'badge' }, initialsFromName(m.displayName || m.username)),
                el('span', null, `${m.displayName || m.username} (@${m.username})`),
                el('span', { className: 'mono muted-text' }, m.userId)
              )
            )
          );
        } catch (err) {
          if (err.status === 503) {
            mount(resultsWrap, el('span', { className: 'muted-text' }, 'Bot sedang offline.'));
          }
        }
      }

      searchBtn.addEventListener('click', runSearch);
      searchInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          runSearch();
        }
      });

      mount(
        liveWrap,
        el('div', { className: 'two-col-grid' }, guildSelect, el('div', { className: 'input-row' }, searchInput, searchBtn)),
        resultsWrap
      );
      await runSearch();
    } catch {
      // ignore offline
    }
  }

  root.appendChild(el('div', { className: 'field-label mb-2' }, label));
  root.appendChild(liveWrap);
  root.appendChild(el('div', { className: 'input-row' }, manualInput, useBtn));
  root.appendChild(errorLine);

  initLiveSearch();

  return {
    element: root,
    getValue: () => manualInput.value.trim(),
    setValue: (uid) => {
      manualInput.value = uid || '';
    },
  };
}

/**
 * Dual-mode Bot Whitelist Picker (pilih bot dari server saat online + input manual Snowflake User ID).
 */
export function createBotWhitelistPicker({
  initialIds = [],
  label = 'Whitelist Bot Discord',
  help = '',
  memberMap = null,
  onChange = () => {},
} = {}) {
  let selectedIds = [...new Set((initialIds || []).map((x) => String(x).trim()).filter(isSnowflake))];
  const localMemberMap = new Map(memberMap || []);

  const root = el('div', { className: 'picker-box' });
  const liveWrap = el('div', { className: 'mb-2' });
  const resultsWrap = el('div', { className: 'chip-list' });
  const chipsWrap = el('div', { className: 'chip-list' });
  const errorLine = el('p', { className: 'field-error mt-2', hidden: true });

  const manualInput = el('input', {
    type: 'text',
    className: 'mono',
    placeholder: 'Tempel User ID bot 17–20 digit (pisah koma/spasi)…',
  });

  function setError(msg) {
    if (!msg) {
      errorLine.hidden = true;
      errorLine.textContent = '';
    } else {
      errorLine.hidden = false;
      errorLine.textContent = msg;
    }
  }

  function addIds(rawList, metaById = null) {
    const tokens = String(rawList || '')
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;

    for (const id of tokens) {
      if (!isSnowflake(id)) {
        setError(`User ID "${id}" tidak valid (wajib 17–20 digit angka).`);
        return;
      }
    }

    if (metaById) {
      for (const [k, v] of metaById.entries()) {
        localMemberMap.set(String(k), v);
      }
    }

    setError('');
    const set = new Set(selectedIds);
    for (const id of tokens) set.add(id);
    selectedIds = [...set];
    manualInput.value = '';
    renderChips();
    onChange([...selectedIds]);
  }

  function removeId(id) {
    selectedIds = selectedIds.filter((item) => item !== id);
    renderChips();
    onChange([...selectedIds]);
  }

  function renderChips() {
    if (selectedIds.length === 0) {
      mount(
        chipsWrap,
        el('span', { className: 'muted-text' }, 'Belum ada bot di-whitelist (semua bot lain diabaikan).')
      );
      return;
    }
    const nodes = selectedIds.map((id) => {
      const info = localMemberMap.get(id);
      const display = info
        ? `${info.displayName || info.username} (@${info.username})`
        : 'Bot Whitelist';
      return el(
        'span',
        { className: 'chip-item' },
        el('span', { className: 'badge' }, 'BOT'),
        el('span', null, display),
        el('span', { className: 'mono muted-text' }, id),
        el(
          'button',
          {
            type: 'button',
            className: 'chip-remove',
            'aria-label': `Hapus bot ${id}`,
            onClick: () => removeId(id),
          },
          '×'
        )
      );
    });
    mount(chipsWrap, ...nodes);
  }

  const addBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-sm',
      onClick: () => addIds(manualInput.value),
    },
    icon('plus', 14),
    'Tambah ID'
  );

  manualInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      addIds(manualInput.value);
    }
  });

  async function initLiveBotDiscovery() {
    try {
      const { botOnline, guilds } = await fetchGuildsSafe();
      if (!botOnline) {
        mount(
          liveWrap,
          el(
            'div',
            { className: 'flex-row muted-text' },
            el('span', { className: 'badge badge-crimson-outline' }, 'BOT OFFLINE'),
            el('span', null, 'Mode input manual User ID Bot (17–20 digit) aktif.')
          )
        );
        return;
      }

      if (guilds.length === 0) {
        mount(liveWrap, el('p', { className: 'muted-text' }, 'Bot belum bergabung ke server mana pun.'));
        return;
      }

      const guildSelect = el(
        'select',
        null,
        ...guilds.map((g) => el('option', { value: g.id }, `${g.name} (${g.id})`))
      );
      const searchInput = el('input', {
        type: 'search',
        placeholder: 'Cari nama atau ID bot di server…',
      });
      const searchBtn = el(
        'button',
        { type: 'button', className: 'btn btn-sm' },
        icon('search', 14),
        'Cari Bot'
      );

      async function runBotSearch() {
        const gid = guildSelect.value;
        const q = searchInput.value.trim();
        try {
          const res = await apiGet(
            `/api/discord/guilds/${encodeURIComponent(gid)}/members?q=${encodeURIComponent(q)}&onlyBots=true&limit=25`
          );
          const bots = res.members || [];
          for (const b of bots) {
            localMemberMap.set(String(b.userId), b);
          }
          renderChips();
          if (bots.length === 0) {
            mount(
              resultsWrap,
              el(
                'span',
                { className: 'muted-text' },
                q
                  ? 'Bot dengan kata kunci tersebut tidak ditemukan. Coba masukkan User ID bot langsung di bawah.'
                  : 'Belum ada bot lain di cache server. Ketik nama bot di kolom cari atau tempel User ID bot di bawah.'
              )
            );
            return;
          }
          mount(
            resultsWrap,
            ...bots.map((b) =>
              el(
                'button',
                {
                  type: 'button',
                  className: 'chip-item',
                  onClick: () => addIds(b.userId, new Map([[b.userId, b]])),
                },
                icon('plus', 12),
                el('span', { className: 'badge' }, 'BOT'),
                el('span', null, `${b.displayName || b.username} (@${b.username})`),
                el('span', { className: 'mono muted-text' }, b.userId)
              )
            )
          );
        } catch (err) {
          if (err.status === 503) {
            mount(resultsWrap, el('span', { className: 'muted-text' }, 'Bot sedang offline.'));
          }
        }
      }

      searchBtn.addEventListener('click', runBotSearch);
      guildSelect.addEventListener('change', () => {
        runBotSearch().catch(() => {});
      });
      searchInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          runBotSearch();
        }
      });

      mount(
        liveWrap,
        el('div', { className: 'two-col-grid mb-2' }, guildSelect, el('div', { className: 'input-row' }, searchInput, searchBtn)),
        resultsWrap
      );
      await runBotSearch();
    } catch {
      mount(
        liveWrap,
        el('p', { className: 'muted-text' }, 'Gagal memuat daftar bot live. Gunakan input User ID manual.')
      );
    }
  }

  root.appendChild(el('div', { className: 'field-label mb-2' }, label));
  if (help) root.appendChild(el('p', { className: 'field-help mb-2' }, help));
  root.appendChild(liveWrap);
  root.appendChild(el('div', { className: 'input-row' }, manualInput, addBtn));
  root.appendChild(errorLine);
  root.appendChild(chipsWrap);

  renderChips();
  initLiveBotDiscovery();

  return {
    element: root,
    getValues: () => [...selectedIds],
    setValues: (ids) => {
      selectedIds = [...new Set((ids || []).map((x) => String(x).trim()).filter(isSnowflake))];
      renderChips();
    },
  };
}
