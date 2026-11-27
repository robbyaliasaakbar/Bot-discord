import { apiDelete, apiGet, apiPatch, apiPost } from '../api.js';
import {
  clear,
  el,
  formatBytes,
  formatTimeOnly,
  formatTimestamp,
  initialsFromName,
  isSnowflake,
  mount,
} from '../dom.js';
import { setDirtySection, setOverviewState } from '../state.js';
import {
  fetchGuildResourcesSafe,
  fetchGuildsSafe,
} from '../components/discordPicker.js';
import { icon } from '../components/icons.js';
import { confirmDialog } from '../components/modal.js';
import { toastError, toastInfo, toastSuccess } from '../components/toast.js';

const MAX_DISCORD_MESSAGE_CHARS = 2000;
const MAX_HISTORY_EDIT_CHARS = 4000;
const DEFAULT_MESSAGE_LIMIT = 40;
const AUTO_REFRESH_INTERVAL_MS = 5000;

const TEXT_CHANNEL_TYPES = new Set([
  'text',
  'announcement',
  'voice',
  'stage',
  'forum',
  'thread',
  'public_thread',
  'private_thread',
  'announcement_thread',
  'news',
  'news_thread',
  'guild_text',
]);

function isTextCapableChannel(channel) {
  const type = String(channel?.type || '').trim().toLowerCase();
  if (!type || type === 'category') return false;
  return TEXT_CHANNEL_TYPES.has(type) || type.includes('thread') || type.includes('text');
}

function isSafeHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://')) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function makePreviewSnippet(text, maxLen = 90) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '(pesan tanpa teks)';
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 3)}...`;
}

function formatChannelTypeLabel(type) {
  const t = String(type || 'text').toLowerCase();
  if (t === 'text' || t === 'guild_text') return '';
  if (t === 'announcement' || t === 'news') return 'announcement';
  if (t === 'public_thread' || t === 'private_thread' || t === 'announcement_thread' || t === 'news_thread') {
    return 'thread';
  }
  return t;
}

function buildGroupedChannelNodes(rawChannels, selectedChannelId) {
  const categoryPositionById = new Map();
  const categoryPositionByName = new Map();

  for (const ch of rawChannels || []) {
    if (String(ch?.type || '').toLowerCase() === 'category') {
      const pos = Number.isFinite(Number(ch.position)) ? Number(ch.position) : 9999;
      if (ch.id) categoryPositionById.set(String(ch.id), pos);
      if (ch.name) categoryPositionByName.set(String(ch.name), pos);
    }
  }

  const selectable = (rawChannels || []).filter(isTextCapableChannel);
  if (selectable.length === 0) {
    return { selectable: [], optionGroups: [] };
  }

  const groupsMap = new Map();
  for (const ch of selectable) {
    const catName = ch.parentName ? String(ch.parentName) : '';
    const catId = ch.parentId ? String(ch.parentId) : '';
    const groupKey = catId || catName || '__uncategorized__';
    if (!groupsMap.has(groupKey)) {
      const catPos = catName
        ? (categoryPositionById.get(catId) ?? categoryPositionByName.get(catName) ?? 9999)
        : -1;
      groupsMap.set(groupKey, {
        key: groupKey,
        label: catName ? `#${catName}` : 'Tanpa Kategori',
        catPos,
        channels: [],
      });
    }
    groupsMap.get(groupKey).channels.push(ch);
  }

  const groups = [...groupsMap.values()].sort((a, b) => {
    if (a.catPos !== b.catPos) return a.catPos - b.catPos;
    return a.label.localeCompare(b.label, 'id');
  });

  const optionGroups = groups.map((group) => {
    group.channels.sort((a, b) => {
      const posDiff = Number(a.position ?? 0) - Number(b.position ?? 0);
      if (posDiff !== 0) return posDiff;
      return String(a.name || '').localeCompare(String(b.name || ''), 'id');
    });

    const optionNodes = group.channels.map((ch) => {
      const catLabel = ch.parentName ? ` · #${ch.parentName}` : '';
      const typeLabel = formatChannelTypeLabel(ch.type);
      const typeSuffix = typeLabel ? ` [${typeLabel}]` : '';
      const text = `#${ch.name || ch.id}${catLabel}${typeSuffix}`;
      return el(
        'option',
        {
          value: String(ch.id),
          selected: String(ch.id) === String(selectedChannelId),
        },
        text
      );
    });

    return el('optgroup', { label: group.label }, ...optionNodes);
  });

  return { selectable, optionGroups };
}

function mergeLatestMessages(existing, incoming, incomingHasMore, existingHasMore) {
  if (!Array.isArray(incoming) || incoming.length === 0) {
    return {
      messages: [],
      hasMore: false,
      oldestId: null,
    };
  }

  if (!Array.isArray(existing) || existing.length === 0) {
    return {
      messages: incoming,
      hasMore: Boolean(incomingHasMore),
      oldestId: incoming[0]?.id || null,
    };
  }

  const firstIncomingId = incoming[0]?.id;
  const splitIdx = firstIncomingId
    ? existing.findIndex((m) => String(m.id) === String(firstIncomingId))
    : -1;

  if (splitIdx <= 0) {
    const incomingMap = new Map(incoming.map((m) => [String(m.id), m]));
    const olderKept = [];
    if (existing.length > incoming.length) {
      for (const oldMsg of existing) {
        if (String(oldMsg.id) === String(firstIncomingId)) break;
        if (!incomingMap.has(String(oldMsg.id))) {
          olderKept.push(oldMsg);
        }
      }
    }
    const merged = olderKept.length > 0 ? [...olderKept, ...incoming] : incoming;
    return {
      messages: merged,
      hasMore: olderKept.length > 0 ? Boolean(existingHasMore) : Boolean(incomingHasMore),
      oldestId: merged[0]?.id || null,
    };
  }

  const prefixOlder = existing.slice(0, splitIdx);
  const prefixIds = new Set(prefixOlder.map((m) => String(m.id)));
  const dedupedIncoming = incoming.filter((m) => !prefixIds.has(String(m.id)));
  const merged = [...prefixOlder, ...dedupedIncoming];
  return {
    messages: merged,
    hasMore: prefixOlder.length > 0 ? Boolean(existingHasMore) : Boolean(incomingHasMore),
    oldestId: merged[0]?.id || null,
  };
}

export function mountChatView(container, { onNavigate } = {}) {
  let destroyed = false;
  let activeSubTab = 'live'; // 'live' | 'ram'

  // Live Discord state
  let botOffline = false;
  let guilds = [];
  let selectedGuildId = '';
  let channelsByGuild = new Map();
  let selectedChannelId = '';
  let loadedChannelMeta = { channelId: '', channelName: '', guildId: '', guildName: '' };
  let messages = [];
  let hasMore = false;
  let oldestId = null;
  let lastSyncedAt = null;

  let isLoadingGuilds = false;
  let isLoadingMessages = false;
  let isLoadingOlder = false;
  let filterMode = 'all'; // 'all' | 'self'
  let searchQuery = '';
  let autoRefreshEnabled = false;
  let autoRefreshTimer = null;

  // Live Discord inline editing & composer state
  let editingMessageId = null;
  let editingOriginal = '';
  let editingDraft = '';
  let isSavingEdit = false;
  let deletingMessageId = null;

  let replyTarget = null; // { id, authorName, preview }
  let composerDraft = '';
  let isSendingComposer = false;

  // RAM History state
  let ramBotOffline = false;
  let ramData = { trackedChannels: 0, channelId: null, channels: [] };
  let ramChannelsMap = new Map();
  let ramSearchQuery = '';
  let isLoadingRam = false;
  let editingRamKey = null; // `${channelId}:${index}`
  let editingRamOriginal = '';
  let editingRamDraft = '';
  let isSavingRamEdit = false;

  // Request sequence guards
  let resourcesSeq = 0;
  let messagesSeq = 0;
  let ramSeq = 0;

  // Persistent layout slots (prevent losing focus when inner lists update)
  const root = el('div');
  const subtabSlot = el('div');
  const bodySlot = el('div');

  const liveToolbarSlot = el('div', { className: 'mb-4' });
  const liveTimelineSlot = el('div');
  const liveComposerSlot = el('div');
  const timelineViewportEl = el('div', { className: 'chat-timeline-viewport' });

  const ramFilterSlot = el('div', { className: 'mb-4' });
  const ramListSlot = el('div');

  function syncDirtyState() {
    const liveDirty =
      editingMessageId !== null && editingDraft.trim() !== editingOriginal.trim();
    const ramDirty =
      editingRamKey !== null && editingRamDraft.trim() !== editingRamOriginal.trim();
    setDirtySection('chat-edit', liveDirty || ramDirty);
  }

  function clearAutoRefreshTimer() {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  }

  function syncAutoRefreshTimer() {
    clearAutoRefreshTimer();
    if (!autoRefreshEnabled || destroyed) return;
    autoRefreshTimer = setInterval(() => {
      if (
        destroyed ||
        activeSubTab !== 'live' ||
        !autoRefreshEnabled ||
        botOffline ||
        !selectedChannelId ||
        editingMessageId !== null ||
        isLoadingMessages ||
        isLoadingOlder
      ) {
        return;
      }
      loadMessages({ silent: true, autoScrollMode: 'if-bottom' });
    }, AUTO_REFRESH_INTERVAL_MS);
  }

  function renderSubTabs() {
    const ramBadgeCount = ramData?.trackedChannels ?? 0;
    const tabs = [
      { id: 'live', label: 'CHAT DISCORD LIVE' },
      {
        id: 'ram',
        label: ramBadgeCount > 0 ? `KONTEKS RAM AI (${ramBadgeCount})` : 'KONTEKS RAM AI',
      },
    ];

    mount(
      subtabSlot,
      el(
        'div',
        { className: 'subtab-bar', role: 'tablist' },
        ...tabs.map((t) =>
          el(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': String(activeSubTab === t.id),
              className: activeSubTab === t.id ? 'subtab-btn is-active' : 'subtab-btn',
              onClick: () => {
                if (activeSubTab === t.id) return;
                activeSubTab = t.id;
                renderSubTabs();
                renderActiveTab();
              },
            },
            t.label
          )
        )
      )
    );
  }

  function renderBotOfflineCard(modeLabel) {
    return el(
      'section',
      { className: 'paper-card' },
      el(
        'div',
        { className: 'flex-between mb-3' },
        el(
          'div',
          { className: 'flex-row' },
          el('span', { className: 'status-pill is-offline' }, el('span', { className: 'status-glyph' }), 'BOT OFFLINE'),
          el('span', { className: 'badge mono' }, '503 BOT_OFFLINE')
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => refreshCurrentTab(),
          },
          icon('refresh', 13),
          'Coba Muat Ulang'
        )
      ),
      el('h2', { className: 'section-title' }, 'Bot Discord Sedang Offline'),
      el(
        'p',
        { className: 'editorial-lead mt-2 mb-4' },
        modeLabel === 'ram'
          ? 'Konteks percakapan RAM AI hanya tersedia saat proses bot Discord aktif terhubung ke IPC lokal.'
          : 'Riwayat chat Discord live, pengiriman pesan, serta edit/hapus balasan Aisyah memerlukan koneksi bot Discord aktif.'
      ),
      el(
        'div',
        { className: 'flex-row' },
        el(
          'a',
          {
            href: '#/overview',
            className: 'btn btn-primary btn-sm',
            onClick: (ev) => {
              if (typeof onNavigate === 'function') {
                ev.preventDefault();
                onNavigate('overview');
              }
            },
          },
          icon('play', 14),
          'Buka Overview & Nyalakan Bot'
        )
      )
    );
  }

  function getSelectedGuildChannels() {
    return channelsByGuild.get(selectedGuildId) || [];
  }

  function getSelectedChannelObj() {
    return getSelectedGuildChannels().find((c) => String(c.id) === String(selectedChannelId)) || null;
  }

  function getFilteredMessages() {
    const q = searchQuery.trim().toLowerCase();
    return messages.filter((msg) => {
      if (filterMode === 'self' && !msg.author?.isSelf) {
        return false;
      }
      if (q) {
        const hay = [
          msg.id,
          msg.content,
          msg.cleanContent,
          msg.author?.displayName,
          msg.author?.username,
          msg.author?.id,
          msg.replyTo?.authorName,
          msg.replyTo?.preview,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderLiveToolbar() {
    const guildChannels = getSelectedGuildChannels();
    const { selectable, optionGroups } = buildGroupedChannelNodes(guildChannels, selectedChannelId);

    const guildSelect = el(
      'select',
      {
        'aria-label': 'Pilih Server Discord',
        disabled: isLoadingGuilds || guilds.length === 0,
        onChange: () => {
          selectedGuildId = guildSelect.value;
          selectedChannelId = '';
          messages = [];
          hasMore = false;
          oldestId = null;
          editingMessageId = null;
          editingOriginal = '';
          editingDraft = '';
          replyTarget = null;
          syncDirtyState();
          loadGuildResources(selectedGuildId, { force: false, autoLoadMessages: true });
        },
      },
      guilds.length > 0
        ? guilds.map((g) =>
            el(
              'option',
              {
                value: String(g.id),
                selected: String(g.id) === String(selectedGuildId),
              },
              `${g.name} (${g.memberCount ?? 0} member)`
            )
          )
        : [el('option', { value: '' }, isLoadingGuilds ? 'Memuat server…' : 'Belum ada server')]
    );

    const channelSelect = el(
      'select',
      {
        'aria-label': 'Pilih Channel Discord',
        disabled: selectable.length === 0,
        onChange: () => {
          selectedChannelId = channelSelect.value;
          messages = [];
          hasMore = false;
          oldestId = null;
          editingMessageId = null;
          editingOriginal = '';
          editingDraft = '';
          replyTarget = null;
          syncDirtyState();
          renderLiveToolbar();
          renderLiveComposer();
          if (selectedChannelId) {
            loadMessages({ silent: false, autoScrollMode: 'bottom' });
          } else {
            renderLiveTimeline();
          }
        },
      },
      selectable.length > 0
        ? optionGroups
        : [el('option', { value: '' }, 'Tidak ada channel berbasis teks')]
    );

    const isAlreadyLoaded =
      Boolean(selectedChannelId) && loadedChannelMeta.channelId === selectedChannelId;

    const loadBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled: !selectedChannelId || isLoadingMessages,
        onClick: () => loadMessages({ silent: false, autoScrollMode: 'preserve' }),
      },
      icon('refresh', 14),
      isLoadingMessages ? 'Memuat…' : isAlreadyLoaded ? 'Segarkan' : 'Muat Pesan'
    );

    const filterChips = el(
      'div',
      { className: 'pill-strip' },
      ...[
        { id: 'all', label: 'Semua Pesan' },
        { id: 'self', label: 'Hanya Balasan Aisyah' },
      ].map((f) =>
        el(
          'button',
          {
            type: 'button',
            className: filterMode === f.id ? 'filter-pill is-active' : 'filter-pill',
            onClick: () => {
              filterMode = f.id;
              renderLiveToolbar();
              renderLiveTimeline({ autoScrollMode: 'preserve' });
            },
          },
          f.label
        )
      )
    );

    const searchInput = el('input', {
      type: 'search',
      value: searchQuery,
      placeholder: 'Cari isi pesan, @username, atau ID pesan…',
      'aria-label': 'Cari pesan di timeline lokal',
      onInput: () => {
        searchQuery = searchInput.value;
        renderLiveTimeline({ autoScrollMode: 'preserve' });
      },
    });

    const autoRefreshInput = el('input', {
      type: 'checkbox',
      className: 'switch-input',
      checked: autoRefreshEnabled,
      'aria-label': 'Aktifkan Auto-Refresh setiap 5 detik',
      onChange: () => {
        autoRefreshEnabled = autoRefreshInput.checked;
        syncAutoRefreshTimer();
        renderLiveToolbar();
        if (autoRefreshEnabled && selectedChannelId && !editingMessageId) {
          loadMessages({ silent: true, autoScrollMode: 'if-bottom' });
        }
      },
    });

    const autoRefreshControl = el(
      'div',
      { className: 'chat-autorefresh-wrap' },
      el(
        'label',
        { className: 'switch-control' },
        autoRefreshInput,
        el('span', { className: 'switch-track' }, el('span', { className: 'switch-thumb' })),
        el('span', { className: 'label-nippo' }, 'Auto-Refresh (5d)')
      ),
      autoRefreshEnabled
        ? el(
            'span',
            { className: editingMessageId ? 'badge badge-crimson-outline mono' : 'badge badge-solid mono' },
            editingMessageId ? 'DIJEDA SAAT EDIT' : 'LIVE 5D'
          )
        : null
    );

    mount(
      liveToolbarSlot,
      el(
        'section',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'chat-toolbar-grid' },
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Server Discord'),
            guildSelect
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Channel Teks'),
            channelSelect
          ),
          el('div', { className: 'flex-row' }, loadBtn)
        ),
        el(
          'div',
          { className: 'chat-filter-bar' },
          filterChips,
          el('div', { className: 'chat-search-wrap' }, searchInput),
          autoRefreshControl
        )
      )
    );
  }

  function renderAttachmentNodes(msg) {
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    const embedsCount = Number(msg.embedsCount || 0);
    if (attachments.length === 0 && embedsCount <= 0) return null;

    const nodes = attachments.map((att) => {
      const label = `${att.name || 'lampiran'} · ${formatBytes(att.size)}`;
      if (isSafeHttpsUrl(att.url)) {
        return el(
          'a',
          {
            href: att.url.trim(),
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'chat-attachment-chip',
          },
          el('span', { className: 'mono' }, label)
        );
      }
      return el('span', { className: 'chat-attachment-chip mono' }, label);
    });

    if (embedsCount > 0) {
      nodes.push(el('span', { className: 'badge badge-muted mono' }, `${embedsCount} EMBED`));
    }

    return el('div', { className: 'chat-attachments-row' }, ...nodes);
  }

  function openMessageInlineEdit(msg) {
    editingMessageId = msg.id;
    editingOriginal = msg.content ?? msg.cleanContent ?? '';
    editingDraft = editingOriginal;
    syncDirtyState();
    renderLiveToolbar();
    renderLiveTimeline({ autoScrollMode: 'preserve', focusEditorId: msg.id });
  }

  function cancelMessageInlineEdit() {
    editingMessageId = null;
    editingOriginal = '';
    editingDraft = '';
    syncDirtyState();
    renderLiveToolbar();
    renderLiveTimeline({ autoScrollMode: 'preserve' });
  }

  async function saveMessageInlineEdit(msg) {
    if (isSavingEdit) return;
    const trimmed = editingDraft.trim();
    if (!trimmed) {
      toastError('Isi balasan tidak boleh kosong.');
      return;
    }
    if (trimmed.length > MAX_DISCORD_MESSAGE_CHARS) {
      toastError(`Balasan maksimal ${MAX_DISCORD_MESSAGE_CHARS} karakter.`);
      return;
    }

    isSavingEdit = true;
    renderLiveTimeline({ autoScrollMode: 'preserve' });
    try {
      const res = await apiPatch(
        `/api/discord/channels/${encodeURIComponent(selectedChannelId)}/messages/${encodeURIComponent(msg.id)}`,
        { content: trimmed }
      );
      if (destroyed) return;
      const updated = res?.message;
      if (updated) {
        messages = messages.map((m) => (String(m.id) === String(updated.id) ? updated : m));
      }
      editingMessageId = null;
      editingOriginal = '';
      editingDraft = '';
      syncDirtyState();
      toastSuccess('Balasan Aisyah di Discord berhasil diperbarui.');
      renderLiveToolbar();
      renderLiveTimeline({ autoScrollMode: 'preserve' });
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      toastError(err.message);
      renderLiveTimeline({ autoScrollMode: 'preserve' });
    } finally {
      isSavingEdit = false;
    }
  }

  async function handleDeleteMessage(msg) {
    const preview = makePreviewSnippet(msg.cleanContent || msg.content, 140);
    const ok = await confirmDialog({
      eyebrow: 'HAPUS BALASAN DISCORD',
      title: 'Hapus Pesan Aisyah dari Channel?',
      message: preview,
      extraWarning: 'Pesan akan dihapus permanen dari channel Discord dan tidak dapat dipulihkan.',
      confirmLabel: 'Ya, Hapus Pesan',
      danger: true,
    });
    if (!ok || destroyed) return;

    deletingMessageId = msg.id;
    renderLiveTimeline({ autoScrollMode: 'preserve' });
    try {
      await apiDelete(
        `/api/discord/channels/${encodeURIComponent(selectedChannelId)}/messages/${encodeURIComponent(msg.id)}`
      );
      if (destroyed) return;
      messages = messages.filter((m) => String(m.id) !== String(msg.id));
      if (replyTarget && String(replyTarget.id) === String(msg.id)) {
        replyTarget = null;
        renderLiveComposer();
      }
      toastSuccess('Pesan Aisyah berhasil dihapus dari Discord.');
      renderLiveTimeline({ autoScrollMode: 'preserve' });
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      toastError(err.message);
      renderLiveTimeline({ autoScrollMode: 'preserve' });
    } finally {
      deletingMessageId = null;
    }
  }

  function renderMessageCard(msg, focusEditorId = null) {
    const author = msg.author || {};
    const isSelf = Boolean(author.isSelf);
    const isOtherBot = Boolean(author.isBot && !isSelf);
    const displayName = author.displayName || author.username || 'Pengguna';
    const usernameTag = author.username ? `@${author.username}` : author.id || 'unknown';
    const isEditing = editingMessageId !== null && String(editingMessageId) === String(msg.id);
    const isDeleting = deletingMessageId !== null && String(deletingMessageId) === String(msg.id);

    const authorBadges = isSelf
      ? [
          el('span', { className: 'badge badge-solid' }, 'AISYAH'),
          el('span', { className: 'chat-msg-author-name' }, displayName),
          el('span', { className: 'muted-text mono' }, usernameTag),
        ]
      : [
          el('span', { className: 'monogram-badge is-linen' }, initialsFromName(displayName)),
          el('span', { className: 'chat-msg-author-name' }, displayName),
          el('span', { className: 'badge mono' }, usernameTag),
          isOtherBot ? el('span', { className: 'badge badge-muted' }, 'BOT') : null,
        ];

    const actionButtons = el('div', { className: 'chat-msg-actions' });
    if (msg.editable && !isEditing) {
      actionButtons.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            disabled: isDeleting,
            onClick: () => openMessageInlineEdit(msg),
          },
          icon('edit', 13),
          'Edit Balasan'
        )
      );
    }
    if (msg.deletable && !isEditing) {
      actionButtons.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-danger-outline btn-xs',
            disabled: isDeleting,
            onClick: () => handleDeleteMessage(msg),
          },
          icon('trash', 13),
          isDeleting ? 'Menghapus…' : 'Hapus'
        )
      );
    }
    if (!isSelf) {
      actionButtons.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-xs',
            onClick: () => {
              replyTarget = {
                id: msg.id,
                authorName: displayName,
                preview: makePreviewSnippet(msg.cleanContent || msg.content, 100),
              };
              renderLiveComposer({ focusInput: true });
            },
          },
          icon('reply', 13),
          'Balas sbg Aisyah'
        )
      );
    }

    const replyStrip = msg.replyTo
      ? el(
          'div',
          { className: 'chat-reply-strip' },
          icon('reply', 12),
          el('span', null, 'Membalas '),
          el('span', { className: 'chat-reply-author' }, `@${msg.replyTo.authorName || 'Pengguna'}`),
          el('span', null, ': '),
          el('span', { className: 'chat-reply-preview' }, msg.replyTo.preview || '(tanpa teks)')
        )
      : null;

    let bodyNode;
    if (isEditing) {
      const len = editingDraft.trim().length;
      const counterNode = el(
        'span',
        {
          className: len > MAX_DISCORD_MESSAGE_CHARS ? 'chat-char-counter is-over' : 'chat-char-counter',
        },
        `${len} / ${MAX_DISCORD_MESSAGE_CHARS}`
      );

      const saveEditBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          disabled: isSavingEdit || len === 0 || len > MAX_DISCORD_MESSAGE_CHARS,
          onClick: () => saveMessageInlineEdit(msg),
        },
        icon('check', 14),
        isSavingEdit ? 'Menyimpan…' : 'Simpan Edit ke Discord'
      );

      const editTextarea = el('textarea', {
        className: 'chat-inline-textarea',
        rows: '4',
        disabled: isSavingEdit,
        'aria-label': 'Edit isi balasan Aisyah',
        placeholder: 'Tulis balasan Aisyah yang baru…',
      });
      editTextarea.value = editingDraft;

      editTextarea.addEventListener('input', () => {
        editingDraft = editTextarea.value;
        const nextLen = editingDraft.trim().length;
        counterNode.textContent = `${nextLen} / ${MAX_DISCORD_MESSAGE_CHARS}`;
        counterNode.className =
          nextLen > MAX_DISCORD_MESSAGE_CHARS ? 'chat-char-counter is-over' : 'chat-char-counter';
        saveEditBtn.disabled =
          isSavingEdit || nextLen === 0 || nextLen > MAX_DISCORD_MESSAGE_CHARS;
        syncDirtyState();
      });

      editTextarea.addEventListener('keydown', (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
          ev.preventDefault();
          if (!saveEditBtn.disabled) saveMessageInlineEdit(msg);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          cancelMessageInlineEdit();
        }
      });

      if (focusEditorId && String(focusEditorId) === String(msg.id)) {
        queueMicrotask(() => {
          editTextarea.focus();
          const pos = editTextarea.value.length;
          editTextarea.setSelectionRange(pos, pos);
        });
      }

      bodyNode = el(
        'div',
        { className: 'chat-inline-editor' },
        editTextarea,
        el(
          'div',
          { className: 'chat-editor-foot' },
          el(
            'div',
            { className: 'flex-row' },
            counterNode,
            el('span', { className: 'muted-text mono' }, 'Ctrl/Cmd+Enter simpan · Esc batal')
          ),
          el(
            'div',
            { className: 'flex-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                disabled: isSavingEdit,
                onClick: cancelMessageInlineEdit,
              },
              'Batal'
            ),
            saveEditBtn
          )
        )
      );
    } else {
      const displayText = msg.cleanContent ?? msg.content ?? '';
      bodyNode = displayText.trim()
        ? el('div', { className: 'chat-msg-body' }, displayText)
        : el('div', { className: 'chat-msg-empty-body' }, '(Pesan tanpa teks)');
    }

    return el(
      'article',
      {
        className: isSelf ? 'chat-msg-card is-self' : 'chat-msg-card',
        dataset: { msgId: String(msg.id) },
      },
      el(
        'div',
        { className: 'chat-msg-head' },
        el('div', { className: 'chat-msg-author' }, ...authorBadges),
        actionButtons
      ),
      el(
        'div',
        { className: 'chat-msg-meta' },
        el('span', null, formatTimestamp(msg.createdAt)),
        msg.editedAt
          ? el(
              'span',
              {
                className: 'badge badge-muted mono',
                title: `Terakhir diedit: ${formatTimestamp(msg.editedAt)}`,
              },
              `(diedit · ${formatTimestamp(msg.editedAt)})`
            )
          : null,
        el('span', null, `ID ${msg.id}`)
      ),
      replyStrip,
      bodyNode,
      renderAttachmentNodes(msg)
    );
  }

  function renderLiveTimeline({ autoScrollMode = 'preserve', focusEditorId = null } = {}) {
    if (!selectedChannelId) {
      mount(
        liveTimelineSlot,
        el(
          'div',
          { className: 'paper-card muted-text' },
          guilds.length === 0
            ? 'Bot belum bergabung ke server Discord mana pun.'
            : 'Pilih server dan channel berbasis teks di atas untuk melihat riwayat percakapan.'
        )
      );
      return;
    }

    const prevScrollTop = timelineViewportEl.scrollTop;
    const prevScrollHeight = timelineViewportEl.scrollHeight;
    const wasNearBottom =
      prevScrollHeight - prevScrollTop - timelineViewportEl.clientHeight < 90;

    const activeChannel = getSelectedChannelObj();
    const activeGuild = guilds.find((g) => String(g.id) === String(selectedGuildId));
    const channelLabel = `#${loadedChannelMeta.channelName || activeChannel?.name || selectedChannelId}`;
    const guildLabel = loadedChannelMeta.guildName || activeGuild?.name || '';
    const filtered = getFilteredMessages();

    const header = el(
      'div',
      { className: 'chat-timeline-head' },
      el(
        'div',
        { className: 'flex-row' },
        el('strong', null, channelLabel),
        guildLabel ? el('span', { className: 'muted-text' }, `· ${guildLabel}`) : null,
        activeChannel?.type && formatChannelTypeLabel(activeChannel.type)
          ? el('span', { className: 'badge' }, formatChannelTypeLabel(activeChannel.type))
          : null
      ),
      el(
        'div',
        { className: 'flex-row' },
        el(
          'span',
          { className: 'badge mono' },
          filtered.length === messages.length
            ? `${messages.length} pesan`
            : `${filtered.length} / ${messages.length} pesan`
        ),
        lastSyncedAt
          ? el('span', { className: 'muted-text mono' }, `Sync ${formatTimeOnly(lastSyncedAt)}`)
          : null
      )
    );

    const nodes = [];

    if (hasMore && oldestId) {
      nodes.push(
        el(
          'div',
          { className: 'chat-older-bar' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              disabled: isLoadingOlder || isLoadingMessages,
              onClick: () => loadOlderMessages(),
            },
            icon('history', 14),
            isLoadingOlder ? 'Memuat Pesan Lama…' : 'Muat Pesan Lebih Lama'
          )
        )
      );
    } else if (messages.length > 0) {
      nodes.push(el('div', { className: 'chat-archival-divider' }, 'Awal riwayat yang tersedia'));
    }

    if (isLoadingMessages && messages.length === 0) {
      nodes.push(
        el('div', { className: 'paper-card muted-text' }, 'Memuat pesan terbaru dari Discord…')
      );
    } else if (messages.length === 0) {
      nodes.push(
        el(
          'div',
          { className: 'paper-card muted-text' },
          'Belum ada pesan yang ditemukan di channel ini.'
        )
      );
    } else if (filtered.length === 0) {
      nodes.push(
        el(
          'div',
          { className: 'paper-card flex-between' },
          el('span', { className: 'muted-text' }, 'Tidak ada pesan yang sesuai dengan filter atau pencarian.'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              onClick: () => {
                filterMode = 'all';
                searchQuery = '';
                renderLiveToolbar();
                renderLiveTimeline({ autoScrollMode: 'preserve' });
              },
            },
            'Reset Filter'
          )
        )
      );
    } else {
      for (const msg of filtered) {
        nodes.push(renderMessageCard(msg, focusEditorId));
      }
    }

    clear(timelineViewportEl);
    for (const n of nodes) {
      timelineViewportEl.appendChild(n);
    }

    mount(
      liveTimelineSlot,
      el('section', { className: 'chat-timeline-shell', 'aria-label': 'Timeline Pesan Discord' }, header, timelineViewportEl)
    );

    if (autoScrollMode === 'bottom') {
      timelineViewportEl.scrollTop = timelineViewportEl.scrollHeight;
    } else if (autoScrollMode === 'prepend') {
      const nextHeight = timelineViewportEl.scrollHeight;
      timelineViewportEl.scrollTop = Math.max(0, nextHeight - prevScrollHeight + prevScrollTop);
    } else if (autoScrollMode === 'if-bottom') {
      if (wasNearBottom) {
        timelineViewportEl.scrollTop = timelineViewportEl.scrollHeight;
      } else {
        timelineViewportEl.scrollTop = prevScrollTop;
      }
    } else {
      timelineViewportEl.scrollTop = prevScrollTop;
    }
  }

  function renderLiveComposer({ focusInput = false } = {}) {
    if (!selectedChannelId || botOffline) {
      mount(liveComposerSlot);
      return;
    }

    const activeChannel = getSelectedChannelObj();
    const channelName = loadedChannelMeta.channelName || activeChannel?.name || selectedChannelId;

    const replyChip = replyTarget
      ? el(
          'div',
          { className: 'chat-reply-target-chip mb-3' },
          el(
            'div',
            { className: 'flex-row' },
            icon('reply', 14),
            el('span', null, 'Membalas '),
            el('strong', null, `@${replyTarget.authorName}`),
            el('span', { className: 'muted-text' }, `: "${replyTarget.preview}"`)
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-xs',
              onClick: () => {
                replyTarget = null;
                renderLiveComposer();
              },
            },
            icon('close', 12),
            'Batal Reply'
          )
        )
      : null;

    const trimmedLen = composerDraft.trim().length;
    const counterNode = el(
      'span',
      {
        className:
          trimmedLen > MAX_DISCORD_MESSAGE_CHARS ? 'chat-char-counter is-over' : 'chat-char-counter',
      },
      `${trimmedLen} / ${MAX_DISCORD_MESSAGE_CHARS}`
    );

    const sendBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled:
          isSendingComposer || trimmedLen === 0 || trimmedLen > MAX_DISCORD_MESSAGE_CHARS,
        onClick: () => handleSendComposer(),
      },
      icon('send', 14),
      isSendingComposer ? 'Mengirim…' : replyTarget ? 'Kirim Balasan Aisyah' : 'Kirim sebagai Aisyah'
    );

    const composerTextarea = el('textarea', {
      className: 'chat-composer-textarea',
      rows: '3',
      disabled: isSendingComposer,
      'aria-label': `Kirim pesan sebagai Aisyah ke #${channelName}`,
      placeholder: replyTarget
        ? `Tulis balasan Aisyah untuk @${replyTarget.authorName}…`
        : `Tulis pesan baru sebagai Aisyah di #${channelName}…`,
    });
    composerTextarea.value = composerDraft;

    composerTextarea.addEventListener('input', () => {
      composerDraft = composerTextarea.value;
      const len = composerDraft.trim().length;
      counterNode.textContent = `${len} / ${MAX_DISCORD_MESSAGE_CHARS}`;
      counterNode.className =
        len > MAX_DISCORD_MESSAGE_CHARS ? 'chat-char-counter is-over' : 'chat-char-counter';
      sendBtn.disabled =
        isSendingComposer || len === 0 || len > MAX_DISCORD_MESSAGE_CHARS;
    });

    composerTextarea.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        if (!sendBtn.disabled) {
          handleSendComposer();
        }
      }
    });

    mount(
      liveComposerSlot,
      el(
        'section',
        { className: 'paper-card chat-composer-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el(
            'div',
            { className: 'flex-row' },
            el('h2', { className: 'section-title' }, 'Kirim / Balas sebagai Aisyah'),
            el('span', { className: 'badge mono' }, `#${channelName}`)
          ),
          el('span', { className: 'badge badge-solid' }, 'IDENTITAS: AISYAH')
        ),
        replyChip,
        el('div', { className: 'field-group' }, composerTextarea),
        el(
          'div',
          { className: 'chat-editor-foot mt-3' },
          el(
            'div',
            { className: 'flex-row' },
            counterNode,
            el('span', { className: 'muted-text mono' }, 'Ctrl/Cmd+Enter untuk kirim')
          ),
          sendBtn
        )
      )
    );

    if (focusInput) {
      queueMicrotask(() => {
        composerTextarea.focus();
        composerTextarea.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  }

  async function handleSendComposer() {
    if (isSendingComposer || !selectedChannelId) return;
    const trimmed = composerDraft.trim();
    if (!trimmed) {
      toastError('Isi pesan tidak boleh kosong.');
      return;
    }
    if (trimmed.length > MAX_DISCORD_MESSAGE_CHARS) {
      toastError(`Pesan maksimal ${MAX_DISCORD_MESSAGE_CHARS} karakter.`);
      return;
    }
    if (replyTarget && !isSnowflake(replyTarget.id)) {
      toastError('ID pesan target reply tidak valid.');
      return;
    }

    isSendingComposer = true;
    renderLiveComposer();

    try {
      const payload = {
        content: trimmed,
        ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
      };
      const res = await apiPost(
        `/api/discord/channels/${encodeURIComponent(selectedChannelId)}/messages`,
        payload
      );
      if (destroyed) return;
      const sentMsg = res?.message;
      if (sentMsg) {
        const exists = messages.some((m) => String(m.id) === String(sentMsg.id));
        messages = exists
          ? messages.map((m) => (String(m.id) === String(sentMsg.id) ? sentMsg : m))
          : [...messages, sentMsg];
      }
      composerDraft = '';
      replyTarget = null;
      lastSyncedAt = new Date().toISOString();
      toastSuccess('Pesan berhasil dikirim sebagai Aisyah.');
      renderLiveTimeline({ autoScrollMode: 'bottom' });
      renderLiveComposer({ focusInput: true });
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      toastError(err.message);
      renderLiveComposer();
    } finally {
      isSendingComposer = false;
    }
  }

  function handleBotWentOffline() {
    botOffline = true;
    ramBotOffline = true;
    clearAutoRefreshTimer();
    editingMessageId = null;
    editingOriginal = '';
    editingDraft = '';
    editingRamKey = null;
    editingRamOriginal = '';
    editingRamDraft = '';
    syncDirtyState();
    renderActiveTab();
    apiGet('/api/system/overview')
      .then((ov) => {
        if (!destroyed) setOverviewState(ov);
      })
      .catch(() => {});
  }

  async function loadMessages({ silent = false, autoScrollMode = 'bottom' } = {}) {
    if (!selectedChannelId) return;
    const targetChannel = selectedChannelId;
    const mySeq = ++messagesSeq;
    isLoadingMessages = true;
    if (!silent) renderLiveToolbar();

    try {
      const res = await apiGet(
        `/api/discord/channels/${encodeURIComponent(targetChannel)}/messages?limit=${DEFAULT_MESSAGE_LIMIT}`
      );
      if (destroyed || mySeq !== messagesSeq || selectedChannelId !== targetChannel) return;

      botOffline = false;
      const incoming = Array.isArray(res?.messages) ? res.messages : [];
      loadedChannelMeta = {
        channelId: res?.channelId || targetChannel,
        channelName: res?.channelName || '',
        guildId: res?.guildId || selectedGuildId,
        guildName: res?.guildName || '',
      };

      if (silent) {
        const merged = mergeLatestMessages(messages, incoming, res?.hasMore, hasMore);
        messages = merged.messages;
        hasMore = merged.hasMore;
        oldestId = merged.oldestId;
      } else {
        messages = incoming;
        hasMore = Boolean(res?.hasMore);
        oldestId = res?.oldestId || incoming[0]?.id || null;
      }
      lastSyncedAt = new Date().toISOString();
      if (!silent) {
        renderLiveToolbar();
        renderLiveComposer();
      }
      renderLiveTimeline({ autoScrollMode });
    } catch (err) {
      if (destroyed || mySeq !== messagesSeq) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      if (!silent && err.status !== 401) {
        toastError(err.message);
      }
    } finally {
      if (!destroyed && mySeq === messagesSeq) {
        isLoadingMessages = false;
        if (!silent && !botOffline && activeSubTab === 'live') {
          renderLiveToolbar();
        }
      }
    }
  }

  async function loadOlderMessages() {
    if (!selectedChannelId || !hasMore || !oldestId || isLoadingOlder) return;
    const targetChannel = selectedChannelId;
    const cursorId = oldestId;
    isLoadingOlder = true;
    renderLiveTimeline({ autoScrollMode: 'preserve' });

    try {
      const res = await apiGet(
        `/api/discord/channels/${encodeURIComponent(targetChannel)}/messages?limit=${DEFAULT_MESSAGE_LIMIT}&before=${encodeURIComponent(cursorId)}`
      );
      if (destroyed || selectedChannelId !== targetChannel) return;
      const older = Array.isArray(res?.messages) ? res.messages : [];
      const existingIds = new Set(messages.map((m) => String(m.id)));
      const uniqueOlder = older.filter((m) => !existingIds.has(String(m.id)));
      messages = [...uniqueOlder, ...messages];
      hasMore = Boolean(res?.hasMore);
      oldestId = res?.oldestId || messages[0]?.id || null;
      renderLiveTimeline({ autoScrollMode: 'prepend' });
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      if (err.status !== 401) toastError(err.message);
      renderLiveTimeline({ autoScrollMode: 'preserve' });
    } finally {
      isLoadingOlder = false;
    }
  }

  async function loadGuildResources(guildId, { force = false, autoLoadMessages = true } = {}) {
    if (!guildId) return;
    const mySeq = ++resourcesSeq;
    try {
      const res = await fetchGuildResourcesSafe(guildId, { force });
      if (destroyed || mySeq !== resourcesSeq) return;
      if (!res.botOnline) {
        handleBotWentOffline();
        return;
      }

      const rawChannels = Array.isArray(res.channels) ? res.channels : [];
      channelsByGuild.set(guildId, rawChannels);

      const textChannels = rawChannels.filter(isTextCapableChannel);
      if (!selectedChannelId || !textChannels.some((c) => String(c.id) === String(selectedChannelId))) {
        selectedChannelId = textChannels[0]?.id ? String(textChannels[0].id) : '';
      }

      renderLiveToolbar();
      renderLiveComposer();
      if (autoLoadMessages && selectedChannelId) {
        await loadMessages({ silent: false, autoScrollMode: 'bottom' });
      } else {
        renderLiveTimeline({ autoScrollMode: 'preserve' });
      }
    } catch (err) {
      if (destroyed || mySeq !== resourcesSeq) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      if (err.status !== 401) toastError(err.message);
    }
  }

  async function loadLiveBootstrap({ force = true } = {}) {
    isLoadingGuilds = true;
    renderLiveTabShell();
    try {
      const { botOnline, guilds: fetchedGuilds } = await fetchGuildsSafe({ force });
      if (destroyed) return;
      if (!botOnline) {
        handleBotWentOffline();
        return;
      }

      botOffline = false;
      guilds = Array.isArray(fetchedGuilds) ? fetchedGuilds : [];
      if (!selectedGuildId || !guilds.some((g) => String(g.id) === String(selectedGuildId))) {
        selectedGuildId = guilds[0]?.id ? String(guilds[0].id) : '';
        selectedChannelId = '';
      }

      isLoadingGuilds = false;
      renderLiveTabShell();
      if (selectedGuildId) {
        await loadGuildResources(selectedGuildId, { force, autoLoadMessages: true });
      } else {
        renderLiveToolbar();
        renderLiveTimeline();
        renderLiveComposer();
      }
    } catch (err) {
      if (destroyed) return;
      isLoadingGuilds = false;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      if (err.status !== 401) toastError(err.message);
      renderLiveTabShell();
    }
  }

  function renderLiveTabShell() {
    if (botOffline) {
      mount(bodySlot, renderBotOfflineCard('live'));
      return;
    }
    mount(bodySlot, liveToolbarSlot, liveTimelineSlot, liveComposerSlot);
    renderLiveToolbar();
    renderLiveTimeline({ autoScrollMode: 'preserve' });
    renderLiveComposer();
  }

  // === SUB-TAB 2: KONTEKS RAM AI ===

  function getFilteredRamChannels() {
    const q = ramSearchQuery.trim().toLowerCase();
    const list = Array.isArray(ramData?.channels) ? ramData.channels : [];
    if (!q) return list;

    return list.filter((ch) => {
      const meta = ramChannelsMap.get(String(ch.channelId));
      const channelHay = [ch.channelId, meta?.name, meta?.guildName, meta?.parentName]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (channelHay.includes(q)) return true;
      return (ch.messages || []).some((m) =>
        String(m.content || m.contentPreview || '')
          .toLowerCase()
          .includes(q)
      );
    });
  }

  function openRamInlineEdit(channelId, turn) {
    editingRamKey = `${channelId}:${turn.index}`;
    editingRamOriginal = turn.content ?? turn.contentPreview ?? '';
    editingRamDraft = editingRamOriginal;
    syncDirtyState();
    renderRamList(editingRamKey);
  }

  function cancelRamInlineEdit() {
    editingRamKey = null;
    editingRamOriginal = '';
    editingRamDraft = '';
    syncDirtyState();
    renderRamList();
  }

  async function saveRamInlineEdit(channelId, turn) {
    if (isSavingRamEdit) return;
    const trimmed = editingRamDraft.trim();
    if (!trimmed) {
      toastError('Isi konteks tidak boleh kosong.');
      return;
    }
    if (trimmed.length > MAX_HISTORY_EDIT_CHARS) {
      toastError(`Konteks RAM maksimal ${MAX_HISTORY_EDIT_CHARS} karakter.`);
      return;
    }

    isSavingRamEdit = true;
    renderRamList();
    try {
      const res = await apiPatch(
        `/api/runtime/history/${encodeURIComponent(channelId)}/${encodeURIComponent(turn.index)}`,
        { content: trimmed }
      );
      if (destroyed) return;
      ramData.channels = (ramData.channels || []).map((ch) =>
        String(ch.channelId) === String(channelId)
          ? {
              ...ch,
              messageCount: res?.messageCount ?? ch.messageCount,
              messages: Array.isArray(res?.messages) ? res.messages : ch.messages,
            }
          : ch
      );
      editingRamKey = null;
      editingRamOriginal = '';
      editingRamDraft = '';
      syncDirtyState();
      toastSuccess(`Konteks RAM giliran #${turn.index} berhasil diperbarui.`);
      renderRamFilterBar();
      renderRamList();
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      toastError(err.message);
      renderRamList();
    } finally {
      isSavingRamEdit = false;
    }
  }

  async function handleClearRamChannel(channelId = null, channelDisplay = null) {
    const ok = await confirmDialog({
      eyebrow: 'BERSIHKAN KONTEKS RAM AI',
      title: channelId
        ? `Bersihkan Konteks ${channelDisplay || channelId}?`
        : 'Bersihkan Konteks RAM Semua Channel?',
      message: channelId
        ? `Aisyah akan melupakan riwayat obrolan sementara di RAM untuk channel ${channelDisplay || channelId}. Pesan di Discord tidak ikut terhapus.`
        : 'Seluruh konteks percakapan aktif Aisyah di RAM (src/ai.js) akan dikosongkan. Pesan di Discord tetap aman.',
      confirmLabel: channelId ? 'Ya, Bersihkan Channel' : 'Ya, Bersihkan Semua',
      danger: true,
    });
    if (!ok || destroyed) return;

    try {
      const res = await apiPost('/api/runtime/history/clear', channelId ? { channelId } : {});
      if (destroyed) return;
      editingRamKey = null;
      editingRamOriginal = '';
      editingRamDraft = '';
      syncDirtyState();
      toastSuccess(
        channelId
          ? `Konteks RAM untuk ${channelDisplay || channelId} dibersihkan.`
          : `Berhasil membersihkan ${res?.clearedCount ?? 0} channel dari RAM AI.`
      );
      await loadRamHistory({ forceChannels: false });
    } catch (err) {
      if (destroyed) return;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      toastError(err.message);
    }
  }

  function renderRamFilterBar() {
    const totalTurns = (ramData.channels || []).reduce(
      (acc, ch) => acc + Number(ch.messageCount ?? ch.messages?.length ?? 0),
      0
    );

    const searchInput = el('input', {
      type: 'search',
      value: ramSearchQuery,
      placeholder: 'Filter nama #channel, ID channel, atau isi konteks RAM…',
      'aria-label': 'Filter konteks RAM AI',
      onInput: () => {
        ramSearchQuery = searchInput.value;
        renderRamList();
      },
    });

    mount(
      ramFilterSlot,
      el(
        'section',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el(
            'div',
            null,
            el(
              'div',
              { className: 'flex-row mb-2' },
              el('h2', { className: 'section-title' }, 'Konteks Percakapan Aktif di RAM (src/ai.js)'),
              el('span', { className: 'badge badge-solid mono' }, `${ramData.trackedChannels ?? 0} CHANNEL`),
              el('span', { className: 'badge mono' }, `${totalTurns} GILIRAN`)
            ),
            el(
              'p',
              { className: 'muted-text' },
              'Sunting atau bersihkan konteks ingatan jangka pendek Aisyah di RAM tanpa mengubah pesan yang sudah terbit di Discord.'
            )
          ),
          el(
            'div',
            { className: 'flex-row' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                disabled: isLoadingRam,
                onClick: () => loadRamHistory({ forceChannels: true }),
              },
              icon('refresh', 14),
              isLoadingRam ? 'Memuat…' : 'Segarkan RAM'
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger-outline btn-sm',
                disabled: (ramData.channels || []).length === 0,
                onClick: () => handleClearRamChannel(null, null),
              },
              icon('trash', 13),
              'Bersihkan Semua'
            )
          )
        ),
        el('div', { className: 'field-group' }, searchInput)
      )
    );
  }

  function renderRamList(focusEditorKey = null) {
    if (isLoadingRam && (ramData.channels || []).length === 0) {
      mount(ramListSlot, el('div', { className: 'paper-card muted-text' }, 'Memuat konteks RAM AI…'));
      return;
    }

    const allChannels = ramData.channels || [];
    if (allChannels.length === 0) {
      mount(
        ramListSlot,
        el(
          'div',
          { className: 'linen-card' },
          el('h3', { className: 'card-title' }, 'Belum ada konteks percakapan di RAM'),
          el(
            'p',
            { className: 'muted-text mt-2' },
            'Aisyah belum menyimpan riwayat obrolan sementara sejak proses bot terakhir dinyalakan.'
          )
        )
      );
      return;
    }

    const filtered = getFilteredRamChannels();
    if (filtered.length === 0) {
      mount(
        ramListSlot,
        el(
          'div',
          { className: 'paper-card flex-between' },
          el('span', { className: 'muted-text' }, 'Tidak ada channel atau teks RAM yang sesuai filter.'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              onClick: () => {
                ramSearchQuery = '';
                renderRamFilterBar();
                renderRamList();
              },
            },
            'Reset Filter'
          )
        )
      );
      return;
    }

    const cards = filtered.map((ch) => {
      const chMeta = ramChannelsMap.get(String(ch.channelId));
      const displayName = chMeta?.name ? `#${chMeta.name}` : `Channel ${ch.channelId}`;
      const turns = Array.isArray(ch.messages) ? ch.messages : [];

      const turnNodes = turns.map((turn) => {
        const key = `${ch.channelId}:${turn.index}`;
        const isAssistant = String(turn.role || '').toLowerCase() === 'assistant';
        const isEditing = editingRamKey === key;

        let contentNode;
        if (isEditing) {
          const trimmedLen = editingRamDraft.trim().length;
          const counterNode = el(
            'span',
            {
              className:
                trimmedLen > MAX_HISTORY_EDIT_CHARS ? 'chat-char-counter is-over' : 'chat-char-counter',
            },
            `${trimmedLen} / ${MAX_HISTORY_EDIT_CHARS}`
          );

          const saveBtn = el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              disabled: isSavingRamEdit || trimmedLen === 0 || trimmedLen > MAX_HISTORY_EDIT_CHARS,
              onClick: () => saveRamInlineEdit(ch.channelId, turn),
            },
            icon('check', 14),
            isSavingRamEdit ? 'Menyimpan…' : 'Simpan Konteks'
          );

          const ta = el('textarea', {
            className: 'chat-inline-textarea',
            rows: '4',
            disabled: isSavingRamEdit,
            'aria-label': `Edit konteks RAM giliran ${turn.index}`,
          });
          ta.value = editingRamDraft;

          ta.addEventListener('input', () => {
            editingRamDraft = ta.value;
            const nextLen = editingRamDraft.trim().length;
            counterNode.textContent = `${nextLen} / ${MAX_HISTORY_EDIT_CHARS}`;
            counterNode.className =
              nextLen > MAX_HISTORY_EDIT_CHARS ? 'chat-char-counter is-over' : 'chat-char-counter';
            saveBtn.disabled =
              isSavingRamEdit || nextLen === 0 || nextLen > MAX_HISTORY_EDIT_CHARS;
            syncDirtyState();
          });

          ta.addEventListener('keydown', (ev) => {
            if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
              ev.preventDefault();
              if (!saveBtn.disabled) saveRamInlineEdit(ch.channelId, turn);
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              cancelRamInlineEdit();
            }
          });

          if (focusEditorKey === key) {
            queueMicrotask(() => {
              ta.focus();
              const pos = ta.value.length;
              ta.setSelectionRange(pos, pos);
            });
          }

          contentNode = el(
            'div',
            { className: 'chat-inline-editor' },
            ta,
            el(
              'div',
              { className: 'chat-editor-foot' },
              el(
                'div',
                { className: 'flex-row' },
                counterNode,
                el('span', { className: 'muted-text mono' }, 'Ctrl/Cmd+Enter simpan · Esc batal')
              ),
              el(
                'div',
                { className: 'flex-row' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-sm',
                    disabled: isSavingRamEdit,
                    onClick: cancelRamInlineEdit,
                  },
                  'Batal'
                ),
                saveBtn
              )
            )
          );
        } else {
          contentNode = el(
            'div',
            { className: 'ram-turn-content' },
            turn.content || turn.contentPreview || '(kosong)'
          );
        }

        return el(
          'div',
          { className: isAssistant ? 'ram-turn-card is-assistant' : 'ram-turn-card' },
          el(
            'div',
            { className: 'flex-between' },
            el(
              'div',
              { className: 'flex-row' },
              el(
                'span',
                { className: isAssistant ? 'badge badge-solid' : 'badge' },
                isAssistant ? 'ASSISTANT (AISYAH)' : String(turn.role || 'USER').toUpperCase()
              ),
              el('span', { className: 'badge badge-muted mono' }, `INDEX #${turn.index}`)
            ),
            !isEditing
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-xs',
                    onClick: () => openRamInlineEdit(ch.channelId, turn),
                  },
                  icon('edit', 13),
                  'Edit Konteks'
                )
              : null
          ),
          contentNode
        );
      });

      const openLiveBtn = chMeta
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              onClick: async () => {
                activeSubTab = 'live';
                if (guilds.length === 0) {
                  const gRes = await fetchGuildsSafe().catch(() => ({ guilds: [] }));
                  if (destroyed) return;
                  guilds = Array.isArray(gRes.guilds) ? gRes.guilds : [];
                }
                if (chMeta.guildId) selectedGuildId = String(chMeta.guildId);
                selectedChannelId = String(ch.channelId);
                renderSubTabs();
                renderLiveTabShell();
                if (selectedGuildId && !channelsByGuild.has(selectedGuildId)) {
                  await loadGuildResources(selectedGuildId, { force: false, autoLoadMessages: false });
                }
                await loadMessages({ silent: false, autoScrollMode: 'bottom' });
              },
            },
            icon('chat', 13),
            'Lihat Live Chat'
          )
        : null;

      return el(
        'section',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el(
            'div',
            null,
            el(
              'div',
              { className: 'flex-row' },
              el('h3', { className: 'card-title' }, displayName),
              chMeta?.guildName ? el('span', { className: 'badge' }, chMeta.guildName) : null,
              el('span', { className: 'badge badge-solid mono' }, `${ch.messageCount ?? turns.length} GILIRAN`)
            ),
            el('div', { className: 'muted-text mono mt-2' }, `Channel ID: ${ch.channelId}`)
          ),
          el(
            'div',
            { className: 'flex-row' },
            openLiveBtn,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger-outline btn-xs',
                onClick: () => handleClearRamChannel(ch.channelId, displayName),
              },
              icon('trash', 13),
              'Bersihkan Channel'
            )
          )
        ),
        turns.length > 0
          ? el('div', { className: 'ram-turns-list' }, ...turnNodes)
          : el('p', { className: 'muted-text' }, 'Tidak ada giliran percakapan tersimpan.')
      );
    });

    mount(ramListSlot, el('div', { className: 'ram-channel-list' }, ...cards));
  }

  function renderRamTabShell() {
    if (ramBotOffline) {
      mount(bodySlot, renderBotOfflineCard('ram'));
      return;
    }
    mount(bodySlot, ramFilterSlot, ramListSlot);
    renderRamFilterBar();
    renderRamList();
  }

  async function resolveChannelsWithGuildsMap({ force = false } = {}) {
    const map = new Map();
    try {
      const discovery = await fetchGuildsSafe({ force });
      if (!discovery.botOnline || !Array.isArray(discovery.guilds)) return map;
      if (guilds.length === 0) {
        guilds = discovery.guilds;
      }
      for (const g of discovery.guilds) {
        const res = await fetchGuildResourcesSafe(g.id, { force }).catch(() => null);
        if (res?.channels) {
          channelsByGuild.set(String(g.id), res.channels);
          for (const ch of res.channels) {
            map.set(String(ch.id), { ...ch, guildId: String(g.id), guildName: g.name });
          }
        }
      }
    } catch {
      // Graceful fallback
    }
    return map;
  }

  async function loadRamHistory({ forceChannels = false } = {}) {
    const mySeq = ++ramSeq;
    isLoadingRam = true;
    renderRamTabShell();

    try {
      const res = await apiGet('/api/runtime/history');
      if (destroyed || mySeq !== ramSeq) return;
      ramBotOffline = false;
      botOffline = false;
      ramData = {
        trackedChannels: Number(res?.trackedChannels ?? (res?.channels || []).length),
        channelId: res?.channelId || null,
        channels: Array.isArray(res?.channels) ? res.channels : [],
      };
      isLoadingRam = false;
      renderSubTabs();
      renderRamTabShell();

      // Resolve channel names in background (reuse cached guild resources when available)
      if (forceChannels || ramChannelsMap.size === 0) {
        resolveChannelsWithGuildsMap({ force: forceChannels }).then((map) => {
          if (destroyed || activeSubTab !== 'ram') return;
          if (map && map.size > 0) {
            ramChannelsMap = map;
            renderRamList();
          }
        });
      }
    } catch (err) {
      if (destroyed || mySeq !== ramSeq) return;
      isLoadingRam = false;
      if (err.status === 503 || err.code === 'BOT_OFFLINE') {
        handleBotWentOffline();
        return;
      }
      if (err.status !== 401) toastError(err.message);
      renderRamTabShell();
    }
  }

  function renderActiveTab() {
    if (activeSubTab === 'live') {
      renderLiveTabShell();
      if (botOffline || guilds.length === 0) {
        loadLiveBootstrap({ force: true });
      }
    } else {
      renderRamTabShell();
      loadRamHistory({ forceChannels: ramChannelsMap.size === 0 });
    }
  }

  async function refreshCurrentTab() {
    if (activeSubTab === 'live') {
      botOffline = false;
      await loadLiveBootstrap({ force: true });
      toastInfo('Data chat Discord live diperbarui.');
    } else {
      ramBotOffline = false;
      await loadRamHistory({ forceChannels: true });
      toastInfo('Data konteks RAM AI diperbarui.');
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
        el('p', { className: 'eyebrow-pill' }, '02 / CHAT — RIWAYAT & BALASAN'),
        el('h1', { className: 'page-title' }, 'RIWAYAT CHAT & BALASAN'),
        el(
          'p',
          { className: 'editorial-lead mt-2' },
          'Pantau percakapan live Discord, sunting atau hapus balasan Aisyah, kirim pesan baru, dan atur konteks RAM AI.'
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
            onClick: () => refreshCurrentTab(),
          },
          icon('refresh', 14),
          'Segarkan'
        )
      )
    ),
    subtabSlot,
    bodySlot
  );

  mount(container, root);
  renderSubTabs();
  renderActiveTab();

  return () => {
    destroyed = true;
    clearAutoRefreshTimer();
    setDirtySection('chat-edit', false);
  };
}
