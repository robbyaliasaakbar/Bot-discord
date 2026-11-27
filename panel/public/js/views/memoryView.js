import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  el,
  formatBytes,
  formatTimestamp,
  initialsFromName,
  isSnowflake,
  mount,
} from '../dom.js';
import { setDirtySection } from '../state.js';
import { openBackupDrawer } from '../components/backupDrawer.js';
import {
  fetchGuildsSafe,
  resolveMembersMap,
} from '../components/discordPicker.js';
import { icon } from '../components/icons.js';
import { conflictDialog, confirmDialog, openModal } from '../components/modal.js';
import { toastError, toastSuccess } from '../components/toast.js';

const CATEGORIES = ['member', 'rule', 'event', 'fact', 'general'];
const ROLES = ['super_admin', 'discord_admin', 'member'];

export function mountMemoryView(container) {
  let destroyed = false;
  let activeSubTab = 'profiles'; // 'profiles' | 'entries' | 'raw'

  // Structured state
  let memState = {
    syncStatus: { status: 'synced', mdSha256: null, syncedAt: null },
    counts: { profiles: 0, entries: 0, maxEntries: 100 },
    profiles: [],
    entries: [],
  };
  let guildsList = [];
  let membersMap = new Map();

  // Filters
  let profileRoleFilter = '';
  let profileQuery = '';
  let entryGuildFilter = '';
  let entryCategoryFilter = '';
  let entryQuery = '';

  // Raw editor state
  let rawServerContent = '';
  let rawDraftContent = '';
  let rawMeta = { sha256: null, sizeBytes: 0, updatedAt: null, parsePreview: { profileCount: 0, entryCount: 0 } };
  let rawLoaded = false;

  const root = el('div');
  const subtabSlot = el('div');
  const bodySlot = el('div');

  function updateRawDirty() {
    if (!rawLoaded) {
      setDirtySection('memory-raw', false);
      return;
    }
    setDirtySection('memory-raw', rawDraftContent !== rawServerContent);
  }

  function openProfileModal(existingProfile = null) {
    const isEdit = Boolean(existingProfile);
    const isLockedEnv = Boolean(existingProfile?.isEnvSuperAdmin);

    const userIdInput = el('input', {
      type: 'text',
      className: 'mono',
      value: existingProfile?.user_id || '',
      readOnly: isEdit,
      placeholder: '17–20 digit Discord User ID…',
    });

    const roleSelect = el(
      'select',
      { disabled: isLockedEnv },
      ...ROLES.map((r) =>
        el(
          'option',
          { value: r, selected: (existingProfile?.role || 'member') === r },
          r === 'super_admin' ? 'Super Admin' : r === 'discord_admin' ? 'Discord Admin' : 'Member'
        )
      )
    );

    const callingInput = el('input', {
      type: 'text',
      maxLength: '100',
      value: existingProfile?.calling_user || '',
      placeholder: 'Contoh: Mas Robby / Kak Budi',
    });

    const genderInput = el('input', {
      type: 'text',
      maxLength: '60',
      value: existingProfile?.gender || '',
      placeholder: 'Laki-laki / Perempuan / lainnya…',
    });

    const charTextarea = el('textarea', {
      rows: '4',
      maxLength: '500',
      placeholder: 'Ringkasan karakter, preferensi, atau hubungan dengan komunitas…',
      value: existingProfile?.character_user_id || '',
    });
    charTextarea.value = existingProfile?.character_user_id || '';

    // Quick member lookup when creating new profile
    const memberSearchBox = el('div', { className: 'mb-3' });
    if (!isEdit) {
      const searchQ = el('input', { type: 'search', placeholder: 'Cari member live (bila bot online)…' });
      const searchBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm',
          onClick: async () => {
            if (guildsList.length === 0) return;
            const q = searchQ.value.trim();
            const resBox = el('div', { className: 'chip-list' });
            for (const g of guildsList.slice(0, 3)) {
              const r = await apiGet(
                `/api/discord/guilds/${encodeURIComponent(g.id)}/members?q=${encodeURIComponent(q)}&limit=8`
              ).catch(() => null);
              for (const m of r?.members || []) {
                membersMap.set(m.userId, m);
                resBox.appendChild(
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'chip-item',
                      onClick: () => {
                        userIdInput.value = m.userId;
                        if (!callingInput.value) callingInput.value = m.displayName || m.username;
                      },
                    },
                    `${m.displayName || m.username} (${m.userId})`
                  )
                );
              }
            }
            mount(memberSearchResult, resBox.children.length ? resBox : el('span', { className: 'muted-text' }, 'Tidak ada hasil.'));
          },
        },
        icon('search', 14),
        'Cari Live'
      );
      const memberSearchResult = el('div', { className: 'mt-2' });
      if (guildsList.length > 0) {
        mount(
          memberSearchBox,
          el('div', { className: 'picker-box' }, el('div', { className: 'input-row' }, searchQ, searchBtn), memberSearchResult)
        );
      }
    }

    const errBanner = el('p', { className: 'field-error', hidden: true });

    const close = openModal({
      eyebrow: isEdit ? 'SUNTING PROFIL MEMBER' : 'PROFIL MEMBER BARU',
      title: isEdit ? `Edit Profil ${existingProfile.user_id}` : 'Tambah Data Character Member',
      bodyNodes: [
        memberSearchBox,
        el(
          'div',
          { className: 'form-stack' },
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'User ID Discord'),
            userIdInput
          ),
          el(
            'div',
            { className: 'two-col-grid' },
            el(
              'div',
              { className: 'field-group' },
              el('label', { className: 'field-label' }, 'Role Profil'),
              roleSelect,
              isLockedEnv
                ? el('p', { className: 'field-help' }, 'Terkunci super_admin oleh BOT_ADMIN_USER_IDS di .env.')
                : null
            ),
            el(
              'div',
              { className: 'field-group' },
              el('label', { className: 'field-label' }, 'Gender'),
              genderInput,
              el(
                'div',
                { className: 'pill-strip' },
                ...['Laki laki', 'Perempuan'].map((gOpt) =>
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'filter-pill',
                      onClick: () => {
                        genderInput.value = gOpt;
                      },
                    },
                    gOpt
                  )
                )
              )
            )
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Nama Panggilan (calling_user)'),
            callingInput
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Siapa Dia (character_user_id, maks 500 karakter)'),
            charTextarea
          ),
          errBanner
        ),
      ],
      actions: [
        el('button', { type: 'button', className: 'btn', onClick: () => close() }, 'Batal'),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            onClick: async () => {
              const uid = userIdInput.value.trim();
              if (!isSnowflake(uid)) {
                errBanner.hidden = false;
                errBanner.textContent = 'User ID harus berupa 17–20 digit angka Discord.';
                return;
              }
              try {
                await apiPut(`/api/memory/profiles/${encodeURIComponent(uid)}`, {
                  role: isLockedEnv ? 'super_admin' : roleSelect.value,
                  calling_user: callingInput.value.trim(),
                  gender: genderInput.value.trim(),
                  character_user_id: charTextarea.value.trim(),
                });
                close();
                toastSuccess(`Profil ${uid} berhasil disimpan.`);
                await loadMemoryData();
              } catch (err) {
                errBanner.hidden = false;
                errBanner.textContent = err.message;
              }
            },
          },
          'Simpan Profil'
        ),
      ],
    });
  }

  function openEntryModal(existingEntry = null) {
    const isEdit = Boolean(existingEntry);

    const guildSelect = el(
      'select',
      null,
      el('option', { value: 'global', selected: (existingEntry?.guildId || 'global') === 'global' }, 'Global (Semua Server)'),
      ...guildsList.map((g) =>
        el('option', { value: g.id, selected: existingEntry?.guildId === g.id }, `${g.name} (${g.id})`)
      ),
      el('option', { value: '__manual__', selected: Boolean(existingEntry?.guildId && existingEntry.guildId !== 'global' && !guildsList.some((g) => g.id === existingEntry.guildId)) }, 'Input Guild ID Manual…')
    );

    const manualGuildInput = el('input', {
      type: 'text',
      className: 'mono',
      value: existingEntry?.guildId && existingEntry.guildId !== 'global' ? existingEntry.guildId : '',
      placeholder: 'ID Server Discord (17–20 digit)…',
      hidden: guildSelect.value !== '__manual__',
    });

    guildSelect.addEventListener('change', () => {
      manualGuildInput.hidden = guildSelect.value !== '__manual__';
    });

    const catSelect = el(
      'select',
      null,
      ...CATEGORIES.map((c) =>
        el('option', { value: c, selected: (existingEntry?.category || 'general') === c }, c.toUpperCase())
      )
    );

    const userIdInput = el('input', {
      type: 'text',
      className: 'mono',
      value: existingEntry?.userId || '',
      placeholder: 'User ID terkait (opsional, 17–20 digit)…',
    });

    const contentInput = el('textarea', {
      rows: '4',
      maxLength: '500',
      placeholder: 'Tulis fakta, aturan, atau catatan komunitas (maks 500 karakter)…',
    });
    contentInput.value = existingEntry?.content || '';

    const errBanner = el('p', { className: 'field-error', hidden: true });

    const close = openModal({
      eyebrow: isEdit ? 'SUNTING CATATAN MEMORI' : 'CATATAN KOMUNITAS BARU',
      title: isEdit ? `Edit Catatan ${existingEntry.id}` : 'Tambah Catatan Komunitas',
      bodyNodes: [
        el(
          'div',
          { className: 'form-stack' },
          el(
            'div',
            { className: 'two-col-grid' },
            el(
              'div',
              { className: 'field-group' },
              el('label', { className: 'field-label' }, 'Cakupan Server'),
              guildSelect,
              manualGuildInput
            ),
            el(
              'div',
              { className: 'field-group' },
              el('label', { className: 'field-label' }, 'Kategori'),
              catSelect
            )
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'User ID Terkait (Opsional)'),
            userIdInput
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Isi Catatan (maks 500 karakter)'),
            contentInput
          ),
          errBanner
        ),
      ],
      actions: [
        el('button', { type: 'button', className: 'btn', onClick: () => close() }, 'Batal'),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            onClick: async () => {
              const guildId =
                guildSelect.value === '__manual__' ? manualGuildInput.value.trim() : guildSelect.value;
              if (guildId !== 'global' && !isSnowflake(guildId)) {
                errBanner.hidden = false;
                errBanner.textContent = 'Guild ID harus "global" atau 17–20 digit angka.';
                return;
              }
              const uid = userIdInput.value.trim();
              if (uid && !isSnowflake(uid)) {
                errBanner.hidden = false;
                errBanner.textContent = 'User ID opsional harus 17–20 digit angka atau dikosongkan.';
                return;
              }
              const content = contentInput.value.trim();
              if (!content) {
                errBanner.hidden = false;
                errBanner.textContent = 'Isi catatan tidak boleh kosong.';
                return;
              }
              try {
                if (isEdit) {
                  await apiPut(`/api/memory/entries/${encodeURIComponent(existingEntry.id)}`, {
                    guildId,
                    category: catSelect.value,
                    userId: uid || null,
                    content,
                  });
                } else {
                  await apiPost('/api/memory/entries', {
                    guildId,
                    category: catSelect.value,
                    userId: uid || null,
                    content,
                  });
                }
                close();
                toastSuccess(isEdit ? 'Catatan memori diperbarui.' : 'Catatan memori ditambahkan.');
                await loadMemoryData();
              } catch (err) {
                errBanner.hidden = false;
                errBanner.textContent = err.message;
              }
            },
          },
          isEdit ? 'Simpan Perubahan' : 'Tambah Catatan'
        ),
      ],
    });
  }

  function renderSubTabs() {
    const tabs = [
      { id: 'profiles', label: `PROFIL MEMBER (${memState.counts.profiles})` },
      { id: 'entries', label: `CATATAN KOMUNITAS (${memState.counts.entries}/${memState.counts.maxEntries})` },
      { id: 'raw', label: 'RAW MEMORY.MD' },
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

  function renderCapacityMeter() {
    const entriesCount = Number(memState.counts.entries || 0);
    const maxEntries = Math.max(1, Number(memState.counts.maxEntries || 100));
    const pct = Math.min(100, Math.round((entriesCount / maxEntries) * 100));
    const isNearFull = pct >= 90;

    return el(
      'div',
      { className: 'paper-card mb-4' },
      el(
        'div',
        { className: 'flex-between mb-2' },
        el(
          'div',
          null,
          el('span', { className: 'label-nippo' }, 'KAPASITAS CATATAN KOMUNITAS'),
          isNearFull
            ? el('span', { className: 'badge badge-crimson-solid ml-2' }, 'HAMPIR PENUH')
            : null
        ),
        el(
          'span',
          { className: 'mono' },
          `${entriesCount} / ${maxEntries} (${pct}%) · Sync: ${memState.syncStatus.status || 'synced'}`
        )
      ),
      el('progress', {
        className: isNearFull ? 'atelier-progress is-danger' : 'atelier-progress',
        value: String(entriesCount),
        max: String(maxEntries),
      })
    );
  }

  function renderProfilesTab() {
    const searchInput = el('input', {
      type: 'search',
      value: profileQuery,
      placeholder: 'Cari nama panggilan, ID user, atau karakter…',
      onInput: () => {
        profileQuery = searchInput.value;
        renderListOnly();
      },
    });

    const rolePills = el(
      'div',
      { className: 'pill-strip' },
      ...['', ...ROLES].map((r) =>
        el(
          'button',
          {
            type: 'button',
            className: profileRoleFilter === r ? 'filter-pill is-active' : 'filter-pill',
            onClick: () => {
              profileRoleFilter = r;
              renderProfilesTab();
            },
          },
          r === '' ? 'Semua Role' : r
        )
      )
    );

    const gridWrap = el('div', { className: 'card-grid' });

    function renderListOnly() {
      const q = profileQuery.trim().toLowerCase();
      const filtered = memState.profiles.filter((p) => {
        if (profileRoleFilter && p.role !== profileRoleFilter) return false;
        if (q) {
          const m = membersMap.get(p.user_id);
          const hay = [
            p.user_id,
            p.role,
            p.calling_user,
            p.gender,
            p.character_user_id,
            m?.username,
            m?.displayName,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        mount(
          gridWrap,
          el('div', { className: 'paper-card muted-text' }, 'Tidak ada profil member yang cocok dengan filter.')
        );
        return;
      }

      mount(
        gridWrap,
        ...filtered.map((p) => {
          const liveMember = membersMap.get(p.user_id);
          const primaryName =
            p.calling_user || liveMember?.displayName || liveMember?.username || p.user_id;
          const subTag = liveMember ? `@${liveMember.username}` : 'Discord Member';

          return el(
            'article',
            { className: 'paper-card' },
            el(
              'div',
              { className: 'flex-between mb-3' },
              el(
                'div',
                { className: 'flex-row' },
                el('span', { className: 'monogram-badge' }, initialsFromName(primaryName)),
                el(
                  'div',
                  null,
                  el('h3', { className: 'card-title' }, primaryName),
                  el('div', { className: 'muted-text' }, subTag)
                )
              ),
              p.isEnvSuperAdmin
                ? el('span', { className: 'badge badge-solid' }, icon('lock', 11), 'ENV SUPER ADMIN')
                : el(
                    'span',
                    { className: p.role === 'super_admin' ? 'badge badge-solid' : 'badge' },
                    p.role
                  )
            ),
            el(
              'div',
              { className: 'form-stack' },
              el('div', { className: 'muted-text mono' }, `user_id: ${p.user_id}`),
              el(
                'div',
                null,
                el('span', { className: 'label-nippo' }, 'Gender: '),
                el('span', null, p.gender || '—')
              ),
              el('p', { className: 'editorial-lead' }, p.character_user_id || 'Belum ada deskripsi karakter.')
            ),
            el(
              'div',
              { className: 'flex-between mt-4' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm',
                  onClick: () => openProfileModal(p),
                },
                'Sunting'
              ),
              p.isEnvSuperAdmin
                ? el('span', { className: 'lock-chip' }, icon('lock', 11), 'TERLINDUNGI .ENV')
                : el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-danger-outline btn-sm',
                      onClick: async () => {
                        const ok = await confirmDialog({
                          eyebrow: 'HAPUS PROFIL MEMBER',
                          title: `Hapus Profil ${primaryName}?`,
                          message: `Profil ${p.user_id} akan dihapus dari memory.md dan memory.json (snapshot backup dibuat otomatis).`,
                          confirmLabel: 'Ya, Hapus Profil',
                          danger: true,
                        });
                        if (!ok) return;
                        try {
                          await apiDelete(`/api/memory/profiles/${encodeURIComponent(p.user_id)}`);
                          toastSuccess(`Profil ${p.user_id} dihapus.`);
                          await loadMemoryData();
                        } catch (err) {
                          toastError(err.message);
                        }
                      },
                    },
                    icon('trash', 13),
                    'Hapus'
                  )
            )
          );
        })
      );
    }

    mount(
      bodySlot,
      el(
        'div',
        { className: 'paper-card mb-4' },
        el(
          'div',
          { className: 'matrix-toolbar' },
          el('div', { className: 'matrix-search-wrap' }, searchInput),
          rolePills,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => openProfileModal(null),
            },
            icon('plus', 14),
            'Tambah Profil'
          )
        )
      ),
      gridWrap
    );
    renderListOnly();
  }

  function renderEntriesTab() {
    const guildNameMap = new Map(guildsList.map((g) => [g.id, g.name]));
    const distinctGuildIds = [
      ...new Set(memState.entries.map((e) => e.guildId).filter((id) => id && id !== 'global')),
    ];

    const guildSelect = el(
      'select',
      {
        onChange: () => {
          entryGuildFilter = guildSelect.value;
          renderListOnly();
        },
      },
      el('option', { value: '', selected: entryGuildFilter === '' }, 'Semua Cakupan Server'),
      el('option', { value: 'global', selected: entryGuildFilter === 'global' }, 'Global (Semua Server)'),
      ...distinctGuildIds.map((gid) =>
        el(
          'option',
          { value: gid, selected: entryGuildFilter === gid },
          guildNameMap.get(gid) ? `${guildNameMap.get(gid)} (${gid})` : `Server ${gid}`
        )
      )
    );

    const catSelect = el(
      'select',
      {
        onChange: () => {
          entryCategoryFilter = catSelect.value;
          renderListOnly();
        },
      },
      el('option', { value: '', selected: entryCategoryFilter === '' }, 'Semua Kategori'),
      ...CATEGORIES.map((c) =>
        el('option', { value: c, selected: entryCategoryFilter === c }, c.toUpperCase())
      )
    );

    const searchInput = el('input', {
      type: 'search',
      value: entryQuery,
      placeholder: 'Cari isi catatan, ID memori, atau pembuat…',
      onInput: () => {
        entryQuery = searchInput.value;
        renderListOnly();
      },
    });

    const listWrap = el('div');

    function renderListOnly() {
      const q = entryQuery.trim().toLowerCase();
      const filtered = memState.entries.filter((e) => {
        if (entryGuildFilter && e.guildId !== entryGuildFilter) return false;
        if (entryCategoryFilter && e.category !== entryCategoryFilter) return false;
        if (q) {
          const hay = [e.id, e.guildId, e.category, e.userId, e.content, e.createdBy]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        mount(
          listWrap,
          el('div', { className: 'paper-card muted-text' }, 'Belum ada catatan komunitas yang cocok.')
        );
        return;
      }

      mount(
        listWrap,
        ...filtered.map((entry) => {
          const guildLabel =
            entry.guildId === 'global'
              ? 'GLOBAL'
              : guildNameMap.get(entry.guildId) || `Server ${entry.guildId}`;
          const linkedMember = entry.userId ? membersMap.get(entry.userId) : null;

          return el(
            'article',
            { className: 'paper-card' },
            el(
              'div',
              { className: 'flex-between mb-2' },
              el(
                'div',
                { className: 'flex-row' },
                el('span', { className: 'badge badge-solid mono' }, entry.id),
                el('span', { className: 'badge' }, entry.category),
                el('span', { className: 'badge' }, guildLabel),
                el(
                  'span',
                  { className: entry.lock === 'super_admin' ? 'badge badge-solid' : 'badge' },
                  icon('lock', 11),
                  entry.lock
                )
              ),
              el(
                'div',
                { className: 'flex-row' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-xs',
                    onClick: () => openEntryModal(entry),
                  },
                  'Sunting'
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-danger-outline btn-xs',
                    onClick: async () => {
                      const ok = await confirmDialog({
                        eyebrow: 'HAPUS CATATAN MEMORI',
                        title: `Hapus Catatan ${entry.id}?`,
                        message: entry.content,
                        confirmLabel: 'Ya, Hapus Catatan',
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await apiDelete(`/api/memory/entries/${encodeURIComponent(entry.id)}`);
                        toastSuccess(`Catatan ${entry.id} dihapus.`);
                        await loadMemoryData();
                      } catch (err) {
                        toastError(err.message);
                      }
                    },
                  },
                  icon('trash', 13),
                  'Hapus'
                )
              )
            ),
            el('p', { className: 'editorial-lead' }, entry.content),
            el(
              'div',
              { className: 'muted-text mono mt-2 flex-between' },
              el(
                'span',
                null,
                entry.userId
                  ? `User: ${linkedMember ? `${linkedMember.displayName} (${entry.userId})` : entry.userId}`
                  : 'Catatan umum server/global'
              ),
              el(
                'span',
                null,
                `Oleh: ${entry.createdBy || '—'} · ${formatTimestamp(entry.updatedAt)}`
              )
            )
          );
        })
      );
    }

    mount(
      bodySlot,
      renderCapacityMeter(),
      el(
        'div',
        { className: 'paper-card mb-4' },
        el(
          'div',
          { className: 'matrix-toolbar' },
          el('div', { className: 'matrix-search-wrap' }, searchInput),
          el('div', null, guildSelect),
          el('div', null, catSelect),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => openEntryModal(null),
            },
            icon('plus', 14),
            'Tambah Catatan'
          )
        )
      ),
      listWrap
    );
    renderListOnly();
  }

  async function renderRawTab() {
    if (!rawLoaded) {
      mount(bodySlot, el('div', { className: 'paper-card muted-text' }, 'Memuat memory.md mentah…'));
      try {
        const res = await apiGet('/api/memory/raw');
        if (destroyed) return;
        rawServerContent = res.content || '';
        rawDraftContent = rawServerContent;
        rawMeta = {
          sha256: res.sha256,
          sizeBytes: res.sizeBytes,
          updatedAt: res.updatedAt,
          parsePreview: res.parsePreview || { profileCount: 0, entryCount: 0 },
        };
        rawLoaded = true;
        updateRawDirty();
      } catch (err) {
        if (!destroyed) toastError(err.message);
        return;
      }
    }

    const dirtyBadge = el(
      'span',
      {
        className: 'badge badge-crimson-solid',
        hidden: rawDraftContent === rawServerContent,
      },
      'BELUM DISIMPAN'
    );

    const saveRawBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled: rawDraftContent === rawServerContent,
        onClick: () => saveRawMemory(false),
      },
      icon('check', 14),
      'Simpan & Sinkronkan memory.json'
    );

    const rawStatsBadge = el(
      'span',
      { className: 'badge mono' },
      `${rawDraftContent.length} karakter · ${rawDraftContent ? rawDraftContent.split('\n').length : 0} baris`
    );

    const rawTextarea = el('textarea', {
      className: 'prompt-textarea is-mono',
      spellcheck: 'false',
      'aria-label': 'Editor Raw memory.md',
    });
    rawTextarea.value = rawDraftContent;

    rawTextarea.addEventListener('input', () => {
      rawDraftContent = rawTextarea.value;
      const dirty = rawDraftContent !== rawServerContent;
      dirtyBadge.hidden = !dirty;
      saveRawBtn.disabled = !dirty;
      rawStatsBadge.textContent = `${rawDraftContent.length} karakter · ${rawDraftContent ? rawDraftContent.split('\n').length : 0} baris`;
      updateRawDirty();
    });

    async function saveRawMemory(forceOverwrite = false) {
      try {
        const res = await apiPut('/api/memory/raw', {
          content: rawDraftContent,
          ...(forceOverwrite ? {} : { expectedHash: rawMeta.sha256 }),
        });
        if (destroyed) return;
        rawServerContent = rawDraftContent;
        rawMeta = {
          sha256: res.sha256,
          sizeBytes: res.sizeBytes,
          updatedAt: res.updatedAt,
          parsePreview: {
            profileCount: res.profileCount,
            entryCount: res.entryCount,
          },
        };
        updateRawDirty();
        toastSuccess(
          `memory.md tersimpan & tersinkron (${res.profileCount} profil, ${res.entryCount} catatan).`
        );
        await loadMemoryData();
        renderRawTab();
      } catch (err) {
        if (err.status === 409 || err.code === 'CONFLICT_MODIFIED') {
          const fresh = await apiGet('/api/memory/raw').catch(() => null);
          const choice = await conflictDialog({
            targetName: 'memory.md',
            serverText: fresh?.content ?? '',
            draftText: rawDraftContent,
            serverUpdatedAt: err.details?.serverUpdatedAt || fresh?.updatedAt,
          });
          if (choice === 'reload' && fresh) {
            rawServerContent = fresh.content || '';
            rawDraftContent = rawServerContent;
            rawMeta = {
              sha256: fresh.sha256,
              sizeBytes: fresh.sizeBytes,
              updatedAt: fresh.updatedAt,
              parsePreview: fresh.parsePreview || { profileCount: 0, entryCount: 0 },
            };
            updateRawDirty();
            renderRawTab();
          } else if (choice === 'overwrite') {
            await saveRawMemory(true);
          }
          return;
        }
        toastError(err.message);
      }
    }

    mount(
      bodySlot,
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
              el('h2', { className: 'section-title' }, 'Editor Raw memory.md'),
              dirtyBadge,
              rawStatsBadge,
              el(
                'span',
                { className: 'badge badge-solid mono' },
                `Parsed: ${rawMeta.parsePreview.profileCount} profil · ${rawMeta.parsePreview.entryCount} catatan`
              )
            ),
            el(
              'p',
              { className: 'muted-text mono' },
              `sha256:${String(rawMeta.sha256 || '').slice(0, 10)} · ${formatBytes(rawMeta.sizeBytes)} · ${formatTimestamp(rawMeta.updatedAt)}`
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
                onClick: () => {
                  rawLoaded = false;
                  renderRawTab();
                },
              },
              icon('refresh', 14),
              'Muat Ulang'
            ),
            saveRawBtn
          )
        ),
        rawTextarea
      )
    );
  }

  function renderActiveTab() {
    if (activeSubTab === 'profiles') renderProfilesTab();
    else if (activeSubTab === 'entries') renderEntriesTab();
    else renderRawTab();
  }

  async function loadMemoryData() {
    try {
      const [memRes, guildDiscovery] = await Promise.all([
        apiGet('/api/memory'),
        fetchGuildsSafe().catch(() => ({ botOnline: false, guilds: [] })),
      ]);
      if (destroyed) return;
      memState = {
        syncStatus: memRes.syncStatus || { status: 'synced', mdSha256: null, syncedAt: null },
        counts: memRes.counts || { profiles: 0, entries: 0, maxEntries: 100 },
        profiles: memRes.profiles || [],
        entries: memRes.entries || [],
      };
      guildsList = guildDiscovery.guilds || [];

      renderSubTabs();
      renderActiveTab();

      const allUserIds = [
        ...memState.profiles.map((p) => p.user_id),
        ...memState.entries.map((e) => e.userId).filter(Boolean),
      ];
      resolveMembersMap(allUserIds).then((map) => {
        if (destroyed) return;
        membersMap = map;
        if (activeSubTab !== 'raw') renderActiveTab();
      });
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
        el('p', { className: 'eyebrow-pill' }, '05 / INGATAN JANGKA PANJANG'),
        el('h1', { className: 'page-title' }, 'MEMORY MANAGER'),
        el(
          'p',
          { className: 'editorial-lead mt-2' },
          'Kelola Data Character Member, catatan komunitas lintas server, dan berkas memory.md dengan sinkronisasi atomik ke memory.json.'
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
            onClick: () =>
              openBackupDrawer({
                target: 'memory',
                targetLabel: 'memory.md',
                getCurrentContent: async () => {
                  const res = await apiGet('/api/memory/raw');
                  return res.content || '';
                },
                onRestored: async () => {
                  rawLoaded = false;
                  await loadMemoryData();
                },
              }),
          },
          icon('history', 14),
          'Riwayat Backup'
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            onClick: () => {
              rawLoaded = false;
              loadMemoryData();
            },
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
  loadMemoryData();

  return () => {
    destroyed = true;
    setDirtySection('memory-raw', false);
  };
}
