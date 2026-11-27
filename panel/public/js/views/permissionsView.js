import { apiGet, apiPost, apiPut } from '../api.js';
import { el, initialsFromName, isSnowflake, mount } from '../dom.js';
import { setDirtySection } from '../state.js';
import { openBackupDrawer } from '../components/backupDrawer.js';
import {
  createChannelPicker,
  createMemberPicker,
  resolveChannelsMap,
  resolveMembersMap,
} from '../components/discordPicker.js';
import { icon } from '../components/icons.js';
import { conflictDialog, confirmDialog } from '../components/modal.js';
import { toastError, toastInfo, toastSuccess } from '../components/toast.js';

function clonePolicy(p) {
  return JSON.parse(JSON.stringify(p || {}));
}

function createSwitch({ checked, disabled = false, crimson = false, ariaLabel = '', onChange }) {
  const input = el('input', {
    type: 'checkbox',
    className: 'switch-input',
    checked: Boolean(checked),
    disabled: Boolean(disabled),
    'aria-label': ariaLabel,
  });
  if (!disabled && onChange) {
    input.addEventListener('change', () => onChange(input.checked));
  }
  const track = el('span', { className: 'switch-track' }, el('span', { className: 'switch-thumb' }));
  return el(
    'label',
    {
      className: [
        'switch-control',
        disabled ? 'is-locked' : '',
        crimson ? 'is-crimson' : '',
      ].filter(Boolean).join(' '),
    },
    input,
    track
  );
}

export function mountPermissionsView(container) {
  let destroyed = false;
  let activeSubTab = 'tools'; // 'tools' | 'controls' | 'overrides'
  let catalog = { categories: [], toolsMeta: [], controlsMeta: [] };
  let serverPolicy = null;
  let draftPolicy = null;
  let currentHash = null;

  // Filters
  let selectedCategory = 'all';
  let searchQuery = '';
  let filterChip = 'all'; // 'all' | 'highRisk' | 'destructive' | 'channelOverride'
  const collapsedCategories = new Set();

  // Live resolution maps
  let membersMap = new Map();
  let channelsMap = new Map();

  const root = el('div');
  const saveBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      onClick: () => savePermissions(false),
    },
    icon('check', 14),
    'Simpan Perubahan'
  );
  const dirtyBadge = el('span', { className: 'badge badge-crimson-solid', hidden: true }, 'BELUM DISIMPAN');
  const subtabSlot = el('div');
  const bodySlot = el('div');

  function updateDirtyFlag() {
    if (!serverPolicy || !draftPolicy) {
      setDirtySection('permissions', false);
      dirtyBadge.hidden = true;
      saveBtn.disabled = true;
      return;
    }
    const isDirty = JSON.stringify(serverPolicy) !== JSON.stringify(draftPolicy);
    setDirtySection('permissions', isDirty);
    dirtyBadge.hidden = !isDirty;
    saveBtn.disabled = !isDirty;
  }

  function openChannelOverrideDrawer(toolMeta) {
    const drawerRoot = document.getElementById('drawer-root');
    if (!drawerRoot) return;
    const toolEntry = draftPolicy.tools[toolMeta.name];
    let allowedDraft = [...(toolEntry.allowedChannelIds || [])];
    let deniedDraft = [...(toolEntry.deniedChannelIds || [])];

    const close = () => {
      document.removeEventListener('keydown', onKey);
      drawerRoot.replaceChildren();
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', onKey);

    const allowPicker = createChannelPicker({
      initialIds: allowedDraft,
      multiple: true,
      label: 'Allowed Channel IDs (Whitelist Per Tool)',
      help: 'Jika diisi, tool ini hanya boleh dipakai di channel yang terdaftar di sini.',
      channelMap: channelsMap,
      onChange: (ids) => {
        allowedDraft = ids;
      },
    });

    const denyPicker = createChannelPicker({
      initialIds: deniedDraft,
      multiple: true,
      label: 'Denied Channel IDs (Blacklist Per Tool)',
      help: 'Tool ini ditolak di channel berikut meskipun diizinkan secara global.',
      channelMap: channelsMap,
      onChange: (ids) => {
        deniedDraft = ids;
      },
    });

    const backdrop = el(
      'div',
      {
        className: 'drawer-backdrop',
        onClick: (ev) => {
          if (ev.target === backdrop) close();
        },
      },
      el(
        'aside',
        { className: 'drawer-panel', role: 'dialog', 'aria-modal': 'true' },
        el(
          'div',
          { className: 'drawer-head' },
          el(
            'div',
            null,
            el('p', { className: 'eyebrow-pill' }, 'OVERRIDE CHANNEL TOOL'),
            el('h2', { className: 'section-title' }, toolMeta.label),
            el('p', { className: 'muted-text mono mt-2' }, toolMeta.name)
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              'aria-label': 'Tutup drawer',
              onClick: close,
            },
            icon('close', 16)
          )
        ),
        el(
          'div',
          { className: 'drawer-body form-stack' },
          allowPicker.element,
          denyPicker.element
        ),
        el(
          'div',
          { className: 'drawer-foot' },
          el('button', { type: 'button', className: 'btn', onClick: close }, 'Batal'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onClick: () => {
                toolEntry.allowedChannelIds = allowedDraft;
                toolEntry.deniedChannelIds = deniedDraft;
                updateDirtyFlag();
                renderBody();
                close();
                toastInfo(`Channel override untuk ${toolMeta.label} diperbarui di draft. Klik Simpan Perubahan untuk menerapkan.`);
              },
            },
            'Terapkan ke Draft'
          )
        )
      )
    );

    mount(drawerRoot, backdrop);
  }

  function renderSubTabs() {
    const overrideCount = Object.keys(draftPolicy?.userOverrides || {}).length;
    const tabs = [
      { id: 'tools', label: `TOOLS (${catalog.toolsMeta.length})` },
      { id: 'controls', label: `KONTROL (${catalog.controlsMeta.length})` },
      { id: 'overrides', label: `USER OVERRIDES (${overrideCount})` },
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
                renderBody();
              },
            },
            t.label
          )
        )
      )
    );
  }

  function renderToolsTab() {
    const searchInput = el('input', {
      type: 'search',
      value: searchQuery,
      placeholder: 'Cari nama tool atau deskripsi…',
      onInput: () => {
        searchQuery = searchInput.value;
        renderToolsListOnly();
      },
    });

    const catPills = el(
      'div',
      { className: 'pill-strip mb-3' },
      el(
        'button',
        {
          type: 'button',
          className: selectedCategory === 'all' ? 'filter-pill is-active' : 'filter-pill',
          onClick: () => {
            selectedCategory = 'all';
            renderToolsTab();
          },
        },
        `Semua (${catalog.toolsMeta.length})`
      ),
      ...catalog.categories.map((cat) => {
        const cnt = catalog.toolsMeta.filter((t) => t.category === cat.id).length;
        return el(
          'button',
          {
            type: 'button',
            className: selectedCategory === cat.id ? 'filter-pill is-active' : 'filter-pill',
            onClick: () => {
              selectedCategory = cat.id;
              renderToolsTab();
            },
          },
          `${cat.label} (${cnt})`
        );
      })
    );

    const riskPills = el(
      'div',
      { className: 'pill-strip' },
      ...[
        { id: 'all', label: 'Semua Status' },
        { id: 'highRisk', label: 'High Risk (20)' },
        { id: 'destructive', label: 'Wajib Konfirmasi (6)' },
        { id: 'channelOverride', label: 'Ada Channel Override' },
      ].map((f) =>
        el(
          'button',
          {
            type: 'button',
            className: filterChip === f.id ? 'filter-pill is-active' : 'filter-pill',
            onClick: () => {
              filterChip = f.id;
              renderToolsTab();
            },
          },
          f.label
        )
      )
    );

    const listContainer = el('div');

    function renderToolsListOnly() {
      const needle = searchQuery.trim().toLowerCase();
      const catsToShow = catalog.categories.filter(
        (c) => selectedCategory === 'all' || c.id === selectedCategory
      );

      const accordionNodes = [];
      for (const cat of catsToShow) {
        const items = catalog.toolsMeta.filter((meta) => {
          if (meta.category !== cat.id) return false;
          const entry = draftPolicy.tools[meta.name];
          if (filterChip === 'highRisk' && !meta.highRisk) return false;
          if (filterChip === 'destructive' && !meta.destructive) return false;
          if (
            filterChip === 'channelOverride' &&
            (entry?.allowedChannelIds?.length || 0) === 0 &&
            (entry?.deniedChannelIds?.length || 0) === 0
          ) {
            return false;
          }
          if (needle) {
            const hay = `${meta.name} ${meta.label} ${meta.description}`.toLowerCase();
            if (!hay.includes(needle)) return false;
          }
          return true;
        });

        if (items.length === 0) continue;
        const isCollapsed = collapsedCategories.has(cat.id);

        const bulkGlobalOn = () => {
          for (const m of items) draftPolicy.tools[m.name].enabled = true;
          updateDirtyFlag();
          renderToolsListOnly();
        };
        const bulkGlobalOff = () => {
          for (const m of items) draftPolicy.tools[m.name].enabled = false;
          updateDirtyFlag();
          renderToolsListOnly();
        };
        const bulkAdminToggle = (val) => {
          for (const m of items) draftPolicy.tools[m.name].roles.discord_admin = val;
          updateDirtyFlag();
          renderToolsListOnly();
        };
        const hasPublicMemberTools = items.some((m) => !m.highRisk);
        const bulkMemberToggle = (val) => {
          for (const m of items) {
            if (!m.highRisk) draftPolicy.tools[m.name].roles.member = val;
          }
          updateDirtyFlag();
          renderToolsListOnly();
        };

        const tableRows = items.map((meta) => {
          const entry = draftPolicy.tools[meta.name];
          const chCount =
            (entry.allowedChannelIds?.length || 0) + (entry.deniedChannelIds?.length || 0);

          const confirmCell = meta.destructive
            ? el(
                'div',
                { className: 'form-stack' },
                el(
                  'div',
                  { className: 'flex-row' },
                  createSwitch({
                    checked: entry.requireConfirmation?.super_admin !== false,
                    crimson: true,
                    ariaLabel: `Konfirmasi Super Admin untuk ${meta.label}`,
                    onChange: (val) => {
                      entry.requireConfirmation = {
                        super_admin: Boolean(val),
                        discord_admin: true,
                        member: true,
                      };
                      updateDirtyFlag();
                    },
                  }),
                  el('span', { className: 'muted-text' }, 'Super Admin')
                ),
                el('span', { className: 'lock-chip' }, icon('lock', 11), 'discord_admin: WAJIB')
              )
            : el('span', { className: 'muted-text' }, '—');

          return el(
            'tr',
            { className: entry.enabled ? '' : 'is-disabled-row' },
            el(
              'td',
              null,
              el(
                'div',
                { className: 'tool-title-line' },
                el('span', { className: 'tool-name-main' }, meta.label),
                el('span', { className: 'tool-tech-name' }, meta.name),
                meta.highRisk
                  ? el('span', { className: 'badge badge-crimson-outline' }, 'HIGH RISK')
                  : null,
                meta.destructive
                  ? el('span', { className: 'badge badge-crimson-solid' }, 'WAJIB KONFIRMASI')
                  : null
              ),
              el('p', { className: 'tool-desc' }, meta.description)
            ),
            el(
              'td',
              { className: 'cell-center' },
              createSwitch({
                checked: entry.enabled,
                ariaLabel: `Global aktifkan ${meta.label}`,
                onChange: (val) => {
                  entry.enabled = val;
                  updateDirtyFlag();
                  renderToolsListOnly();
                },
              })
            ),
            el(
              'td',
              { className: 'cell-center' },
              el('span', { className: 'lock-chip' }, icon('lock', 11), 'ON')
            ),
            el(
              'td',
              { className: 'cell-center' },
              createSwitch({
                checked: entry.roles.discord_admin,
                ariaLabel: `Discord Admin ${meta.label}`,
                onChange: (val) => {
                  entry.roles.discord_admin = val;
                  updateDirtyFlag();
                },
              })
            ),
            el(
              'td',
              { className: 'cell-center' },
              meta.highRisk
                ? el('span', { className: 'lock-chip' }, icon('lock', 11), 'OFF')
                : createSwitch({
                    checked: entry.roles.member,
                    ariaLabel: `Member ${meta.label}`,
                    onChange: (val) => {
                      entry.roles.member = val;
                      updateDirtyFlag();
                    },
                  })
            ),
            el('td', null, confirmCell),
            el(
              'td',
              null,
              el(
                'button',
                {
                  type: 'button',
                  className: chCount > 0 ? 'btn btn-primary btn-xs' : 'btn btn-xs',
                  onClick: () => openChannelOverrideDrawer(meta),
                },
                chCount > 0
                  ? `Channel (+${entry.allowedChannelIds.length}/-${entry.deniedChannelIds.length})`
                  : 'Channel'
              )
            )
          );
        });

        const mobileCards = items.map((meta) => {
          const entry = draftPolicy.tools[meta.name];
          const chCount =
            (entry.allowedChannelIds?.length || 0) + (entry.deniedChannelIds?.length || 0);

          return el(
            'div',
            { className: 'mobile-tool-card' },
            el(
              'div',
              { className: 'tool-title-line' },
              el('span', { className: 'tool-name-main' }, meta.label),
              meta.highRisk
                ? el('span', { className: 'badge badge-crimson-outline' }, 'HIGH RISK')
                : null,
              meta.destructive
                ? el('span', { className: 'badge badge-crimson-solid' }, 'KONFIRMASI')
                : null
            ),
            el('div', { className: 'tool-tech-name mt-2' }, meta.name),
            el('p', { className: 'tool-desc' }, meta.description),
            el(
              'div',
              { className: 'mobile-tool-card-grid' },
              el(
                'div',
                { className: 'mobile-role-cell' },
                el('span', null, 'Global'),
                createSwitch({
                  checked: entry.enabled,
                  ariaLabel: `Global ${meta.label}`,
                  onChange: (val) => {
                    entry.enabled = val;
                    updateDirtyFlag();
                    renderToolsListOnly();
                  },
                })
              ),
              el(
                'div',
                { className: 'mobile-role-cell' },
                el('span', null, 'Super Admin'),
                el('span', { className: 'lock-chip' }, icon('lock', 11), 'ON')
              ),
              el(
                'div',
                { className: 'mobile-role-cell' },
                el('span', null, 'Discord Admin'),
                createSwitch({
                  checked: entry.roles.discord_admin,
                  ariaLabel: `Discord Admin ${meta.label}`,
                  onChange: (val) => {
                    entry.roles.discord_admin = val;
                    updateDirtyFlag();
                  },
                })
              ),
              el(
                'div',
                { className: 'mobile-role-cell' },
                el('span', null, 'Member'),
                meta.highRisk
                  ? el('span', { className: 'lock-chip' }, icon('lock', 11), 'OFF')
                  : createSwitch({
                      checked: entry.roles.member,
                      ariaLabel: `Member ${meta.label}`,
                      onChange: (val) => {
                        entry.roles.member = val;
                        updateDirtyFlag();
                      },
                    })
              )
            ),
            meta.destructive
              ? el(
                  'div',
                  { className: 'flex-between mt-3' },
                  el(
                    'div',
                    { className: 'flex-row' },
                    createSwitch({
                      checked: entry.requireConfirmation?.super_admin !== false,
                      crimson: true,
                      ariaLabel: `Konfirmasi Super Admin ${meta.label}`,
                      onChange: (val) => {
                        entry.requireConfirmation = {
                          super_admin: Boolean(val),
                          discord_admin: true,
                          member: true,
                        };
                        updateDirtyFlag();
                      },
                    }),
                    el('span', { className: 'muted-text' }, 'Konfirmasi Super Admin')
                  ),
                  el('span', { className: 'lock-chip' }, icon('lock', 11), 'Admin: WAJIB')
                )
              : null,
            el(
              'div',
              { className: 'mt-3' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-xs btn-block',
                  onClick: () => openChannelOverrideDrawer(meta),
                },
                chCount > 0
                  ? `Atur Channel Override (+${entry.allowedChannelIds.length}/-${entry.deniedChannelIds.length})`
                  : 'Atur Channel Override'
              )
            )
          );
        });

        accordionNodes.push(
          el(
            'section',
            { className: 'category-accordion' },
            el(
              'div',
              { className: 'category-accordion-head' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'category-accordion-toggle',
                  onClick: () => {
                    if (isCollapsed) collapsedCategories.delete(cat.id);
                    else collapsedCategories.add(cat.id);
                    renderToolsListOnly();
                  },
                },
                icon(isCollapsed ? 'chevronRight' : 'chevronDown', 16),
                el(
                  'div',
                  null,
                  el('span', { className: 'card-title' }, `${cat.label} (${items.length})`),
                  el('p', { className: 'muted-text' }, cat.description)
                )
              ),
              el(
                'div',
                { className: 'flex-row' },
                el('button', { type: 'button', className: 'btn btn-xs', onClick: bulkGlobalOn }, 'Global ON'),
                el('button', { type: 'button', className: 'btn btn-xs', onClick: bulkGlobalOff }, 'Global OFF'),
                el('button', { type: 'button', className: 'btn btn-xs', onClick: () => bulkAdminToggle(true) }, 'Admin ON'),
                el('button', { type: 'button', className: 'btn btn-xs', onClick: () => bulkAdminToggle(false) }, 'Admin OFF'),
                hasPublicMemberTools
                  ? el('button', { type: 'button', className: 'btn btn-xs', onClick: () => bulkMemberToggle(true) }, 'Member ON')
                  : null,
                hasPublicMemberTools
                  ? el('button', { type: 'button', className: 'btn btn-xs', onClick: () => bulkMemberToggle(false) }, 'Member OFF')
                  : null
              )
            ),
            isCollapsed
              ? null
              : el(
                  'div',
                  null,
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
                          el('th', null, 'Tool & Risiko'),
                          el('th', { className: 'cell-center' }, 'Global'),
                          el('th', { className: 'cell-center' }, 'Super Admin'),
                          el('th', { className: 'cell-center' }, 'Discord Admin'),
                          el('th', { className: 'cell-center' }, 'Member'),
                          el('th', null, 'Konfirmasi Yes/No'),
                          el('th', null, 'Channel')
                        )
                      ),
                      el('tbody', null, ...tableRows)
                    )
                  ),
                  el('div', { className: 'mobile-tool-cards' }, ...mobileCards)
                )
          )
        );
      }

      if (accordionNodes.length === 0) {
        mount(
          listContainer,
          el('div', { className: 'paper-card muted-text' }, 'Tidak ada tool yang sesuai dengan pencarian atau filter.')
        );
        return;
      }
      mount(listContainer, ...accordionNodes);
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
          riskPills
        ),
        catPills
      ),
      listContainer
    );
    renderToolsListOnly();
  }

  function renderControlsTab() {
    const rows = catalog.controlsMeta.map((meta) => {
      const entry = draftPolicy.controls[meta.name];
      return el(
        'tr',
        { className: entry.enabled ? '' : 'is-disabled-row' },
        el(
          'td',
          null,
          el('div', { className: 'tool-name-main' }, meta.label),
          el('div', { className: 'tool-tech-name' }, meta.name),
          el('p', { className: 'tool-desc' }, meta.description),
          el(
            'div',
            { className: 'flex-row mt-2' },
            ...(meta.linkedTools || []).map((lt) => el('span', { className: 'badge mono' }, lt))
          )
        ),
        el(
          'td',
          { className: 'cell-center' },
          createSwitch({
            checked: entry.enabled,
            ariaLabel: `Global ${meta.label}`,
            onChange: (val) => {
              entry.enabled = val;
              updateDirtyFlag();
              renderControlsTab();
            },
          })
        ),
        el(
          'td',
          { className: 'cell-center' },
          createSwitch({
            checked: entry.roles.super_admin,
            ariaLabel: `Super Admin ${meta.label}`,
            onChange: (val) => {
              entry.roles.super_admin = val;
              updateDirtyFlag();
            },
          })
        ),
        el(
          'td',
          { className: 'cell-center' },
          createSwitch({
            checked: entry.roles.discord_admin,
            ariaLabel: `Discord Admin ${meta.label}`,
            onChange: (val) => {
              entry.roles.discord_admin = val;
              updateDirtyFlag();
            },
          })
        ),
        el(
          'td',
          { className: 'cell-center' },
          createSwitch({
            checked: entry.roles.member,
            ariaLabel: `Member ${meta.label}`,
            onChange: (val) => {
              entry.roles.member = val;
              updateDirtyFlag();
            },
          })
        )
      );
    });

    const mobileCards = catalog.controlsMeta.map((meta) => {
      const entry = draftPolicy.controls[meta.name];
      return el(
        'div',
        { className: 'mobile-tool-card' },
        el('div', { className: 'tool-name-main' }, meta.label),
        el('div', { className: 'tool-tech-name' }, meta.name),
        el('p', { className: 'tool-desc' }, meta.description),
        el(
          'div',
          { className: 'mobile-tool-card-grid' },
          el(
            'div',
            { className: 'mobile-role-cell' },
            el('span', null, 'Global'),
            createSwitch({
              checked: entry.enabled,
              onChange: (val) => {
                entry.enabled = val;
                updateDirtyFlag();
              },
            })
          ),
          el(
            'div',
            { className: 'mobile-role-cell' },
            el('span', null, 'Super Admin'),
            createSwitch({
              checked: entry.roles.super_admin,
              onChange: (val) => {
                entry.roles.super_admin = val;
                updateDirtyFlag();
              },
            })
          ),
          el(
            'div',
            { className: 'mobile-role-cell' },
            el('span', null, 'Discord Admin'),
            createSwitch({
              checked: entry.roles.discord_admin,
              onChange: (val) => {
                entry.roles.discord_admin = val;
                updateDirtyFlag();
              },
            })
          ),
          el(
            'div',
            { className: 'mobile-role-cell' },
            el('span', null, 'Member'),
            createSwitch({
              checked: entry.roles.member,
              onChange: (val) => {
                entry.roles.member = val;
                updateDirtyFlag();
              },
            })
          )
        )
      );
    });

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
            el('h2', { className: 'section-title' }, 'Non-Tool Controls & Tombol Musik'),
            el(
              'p',
              { className: 'muted-text' },
              'Mengatur izin tombol interaksi Discord (Pause, Skip, Stop, Loop, Queue) dan bypass cooldown gambar per role.'
            )
          )
        ),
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
                el('th', null, 'Kontrol & Tool Terkait'),
                el('th', { className: 'cell-center' }, 'Global'),
                el('th', { className: 'cell-center' }, 'Super Admin'),
                el('th', { className: 'cell-center' }, 'Discord Admin'),
                el('th', { className: 'cell-center' }, 'Member')
              )
            ),
            el('tbody', null, ...rows)
          )
        ),
        el('div', { className: 'mobile-tool-cards' }, ...mobileCards)
      )
    );
  }

  function renderOverridesTab() {
    const overrides = draftPolicy.userOverrides || {};
    const userIds = Object.keys(overrides);

    const picker = createMemberPicker({
      label: 'Tambah User Override Baru',
      buttonLabel: 'Tambah User Override',
      onSelect: (uid, meta) => {
        if (!isSnowflake(uid)) return;
        if (meta) membersMap.set(uid, meta);
        if (!draftPolicy.userOverrides[uid]) {
          draftPolicy.userOverrides[uid] = {
            allowTools: [],
            denyTools: [],
            allowControls: [],
            denyControls: [],
          };
          updateDirtyFlag();
          renderSubTabs();
          renderOverridesTab();
        } else {
          toastInfo(`User ${uid} sudah memiliki entri override.`);
        }
      },
    });

    const safeTools = catalog.toolsMeta.filter((t) => !t.highRisk);

    const cards = userIds.map((uid) => {
      const ov = overrides[uid];
      const memberMeta = membersMap.get(uid);
      const displayTitle = memberMeta
        ? `${memberMeta.displayName || memberMeta.username} (@${memberMeta.username})`
        : 'Pengguna Discord';

      const noteInput = el('input', {
        type: 'text',
        value: ov.note || '',
        maxLength: '200',
        placeholder: 'Catatan alasan override (opsional, maks 200 karakter)…',
        onInput: () => {
          const v = noteInput.value.trim();
          if (v) ov.note = v;
          else delete ov.note;
          updateDirtyFlag();
        },
      });

      const toggleOverrideItem = (allowKey, denyKey, itemName, mode) => {
        const allowArr = ov[allowKey] || [];
        const denyArr = ov[denyKey] || [];
        const hasAllow = allowArr.includes(itemName);
        const hasDeny = denyArr.includes(itemName);

        ov[allowKey] = allowArr.filter((x) => x !== itemName);
        ov[denyKey] = denyArr.filter((x) => x !== itemName);

        if (mode === 'allow' && !hasAllow) {
          ov[allowKey].push(itemName);
        } else if (mode === 'deny' && !hasDeny) {
          ov[denyKey].push(itemName);
        }
        updateDirtyFlag();
        renderOverridesTab();
      };

      const renderOverrideMatrixSection = (title, items, allowKey, denyKey, help = '') =>
        el(
          'div',
          { className: 'mt-4' },
          el('div', { className: 'field-label mb-2' }, title),
          help ? el('p', { className: 'field-help mb-2' }, help) : null,
          el(
            'div',
            { className: 'pill-strip' },
            ...items.map((item) => {
              const isAllow = (ov[allowKey] || []).includes(item.name);
              const isDeny = (ov[denyKey] || []).includes(item.name);
              const stateBadge = isAllow ? 'ALLOW' : isDeny ? 'DENY' : 'DEFAULT';
              const nextAction = () => {
                if (!isAllow && !isDeny) {
                  if (item.highRisk && allowKey === 'allowTools') {
                    toggleOverrideItem(allowKey, denyKey, item.name, 'deny');
                  } else {
                    toggleOverrideItem(allowKey, denyKey, item.name, 'allow');
                  }
                } else if (isAllow) {
                  toggleOverrideItem(allowKey, denyKey, item.name, 'deny');
                } else {
                  toggleOverrideItem(allowKey, denyKey, item.name, 'clear');
                }
              };

              return el(
                'button',
                {
                  type: 'button',
                  className: isAllow
                    ? 'filter-pill is-active'
                    : isDeny
                      ? 'badge badge-crimson-solid'
                      : 'filter-pill',
                  onClick: nextAction,
                },
                `${item.label} [${stateBadge}]`
              );
            })
          )
        );

      return el(
        'article',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el(
            'div',
            { className: 'flex-row' },
            el('span', { className: 'monogram-badge' }, initialsFromName(displayTitle)),
            el(
              'div',
              null,
              el('h3', { className: 'card-title' }, displayTitle),
              el('div', { className: 'muted-text mono' }, `ID: ${uid}`)
            )
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger-outline btn-xs',
              onClick: () => {
                delete draftPolicy.userOverrides[uid];
                updateDirtyFlag();
                renderSubTabs();
                renderOverridesTab();
              },
            },
            icon('trash', 13),
            'Hapus Override'
          )
        ),
        el(
          'div',
          { className: 'field-group' },
          el('label', { className: 'field-label' }, 'Catatan Override'),
          noteInput
        ),
        renderOverrideMatrixSection(
          'Override Tools (Klik berulang: Default -> Allow -> Deny -> Default)',
          catalog.toolsMeta,
          'allowTools',
          'denyTools',
          `Catatan Guardrail: ${catalog.toolsMeta.length - safeTools.length} tool high-risk hanya dapat di-DENY lewat User Override dan tidak pernah bisa di-ALLOW untuk member.`
        ),
        renderOverrideMatrixSection(
          'Override Kontrol Interaktif',
          catalog.controlsMeta,
          'allowControls',
          'denyControls'
        )
      );
    });

    mount(
      bodySlot,
      el('div', { className: 'paper-card mb-4' }, picker.element),
      cards.length > 0
        ? el('div', null, ...cards)
        : el(
            'div',
            { className: 'linen-card muted-text' },
            'Belum ada User Override yang terdaftar. Gunakan pemilih member di atas untuk menambahkan pengecualian per user.'
          )
    );
  }

  function renderBody() {
    if (!draftPolicy) {
      mount(bodySlot, el('div', { className: 'paper-card muted-text' }, 'Memuat matriks permission…'));
      return;
    }
    if (activeSubTab === 'tools') renderToolsTab();
    else if (activeSubTab === 'controls') renderControlsTab();
    else renderOverridesTab();
  }

  async function savePermissions(forceOverwrite = false) {
    if (!draftPolicy) return;
    try {
      const payload = {
        tools: draftPolicy.tools,
        controls: draftPolicy.controls,
        userOverrides: draftPolicy.userOverrides,
        ...(forceOverwrite ? {} : { expectedHash: currentHash }),
      };
      const res = await apiPut('/api/permissions', payload);
      if (destroyed) return;
      currentHash = res.sha256;
      serverPolicy = clonePolicy(res.policy);
      draftPolicy = clonePolicy(res.policy);
      updateDirtyFlag();
      renderSubTabs();
      renderBody();
      toastSuccess('Kebijakan permissions berhasil disimpan dan langsung aktif di bot.');
    } catch (err) {
      if (destroyed) return;
      if (err.status === 409 || err.code === 'CONFLICT_MODIFIED') {
        const fresh = await apiGet('/api/permissions').catch(() => null);
        const choice = await conflictDialog({
          targetName: 'data/permissions.json',
          serverText: fresh ? `${JSON.stringify(fresh.policy, null, 2)}\n` : '',
          draftText: `${JSON.stringify(draftPolicy, null, 2)}\n`,
          serverUpdatedAt: err.details?.serverUpdatedAt || fresh?.updatedAt,
        });
        if (choice === 'reload') {
          await loadPermissions();
        } else if (choice === 'overwrite') {
          await savePermissions(true);
        }
        return;
      }
      toastError(err.message, err.code === 'GUARDRAIL_VIOLATION' ? 'Pelanggaran Guardrail' : 'Gagal Menyimpan');
    }
  }

  async function handleResetDefault() {
    const ok = await confirmDialog({
      eyebrow: 'RESET PERMISSIONS',
      title: 'Kembalikan Semua Permissions ke Default?',
      message: 'Seluruh perubahan role tool, konfirmasi, dan user overrides akan dikembalikan ke aturan bawaan sistem (backup otomatis tetap disimpan).',
      confirmLabel: 'Ya, Reset ke Default',
      danger: true,
    });
    if (!ok) return;

    try {
      const res = await apiPost('/api/permissions/reset', { expectedHash: currentHash });
      if (destroyed) return;
      currentHash = res.sha256;
      serverPolicy = clonePolicy(res.policy);
      draftPolicy = clonePolicy(res.policy);
      updateDirtyFlag();
      renderSubTabs();
      renderBody();
      toastSuccess('Permissions dikembalikan ke konfigurasi default.');
    } catch (err) {
      toastError(err.message);
    }
  }

  async function loadPermissions() {
    try {
      const data = await apiGet('/api/permissions');
      if (destroyed) return;
      catalog = data.catalog || { categories: [], toolsMeta: [], controlsMeta: [] };
      currentHash = data.sha256;
      serverPolicy = clonePolicy(data.policy);
      draftPolicy = clonePolicy(data.policy);
      updateDirtyFlag();
      renderSubTabs();
      renderBody();

      // Resolve Discord names asynchronously in background when bot is online
      const overrideIds = Object.keys(draftPolicy.userOverrides || {});
      Promise.all([
        resolveMembersMap(overrideIds),
        resolveChannelsMap(),
      ]).then(([mMap, cMap]) => {
        if (destroyed) return;
        membersMap = mMap;
        channelsMap = cMap;
        if (activeSubTab === 'overrides') renderOverridesTab();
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
        el('p', { className: 'eyebrow-pill' }, '03 / MATRIKS HAK AKSES'),
        el('h1', { className: 'page-title' }, 'PERMISSIONS & GUARDRAILS'),
        el(
          'p',
          { className: 'editorial-lead mt-2' },
          'Kelola izin 37 tool AI, 6 kontrol musik & gambar, serta override per user. Lima hard guardrail selalu dijaga di sisi server.'
        )
      ),
      el(
        'div',
        { className: 'page-header-actions' },
        dirtyBadge,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            onClick: () =>
              openBackupDrawer({
                target: 'permissions',
                targetLabel: 'permissions.json',
                getCurrentContent: () => `${JSON.stringify(draftPolicy || {}, null, 2)}\n`,
                onRestored: () => loadPermissions(),
              }),
          },
          icon('history', 14),
          'Riwayat Backup'
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-danger-outline btn-sm',
            onClick: handleResetDefault,
          },
          'Reset Default'
        ),
        saveBtn
      )
    ),
    subtabSlot,
    bodySlot
  );

  mount(container, root);
  loadPermissions();

  return () => {
    destroyed = true;
    setDirtySection('permissions', false);
  };
}
