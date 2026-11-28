import { apiGet, apiPost, apiPut } from '../api.js';
import { el, formatTimestamp, mount } from '../dom.js';
import {
  appState,
  clearSessionState,
  setCsrfToken,
  setDirtySection,
  setRestartFlags,
} from '../state.js';
import { openBackupDrawer } from '../components/backupDrawer.js';
import {
  createBotWhitelistPicker,
  createChannelPicker,
  resolveChannelsMap,
  resolveMembersMap,
} from '../components/discordPicker.js';
import { icon } from '../components/icons.js';
import { conflictDialog, confirmDialog } from '../components/modal.js';
import { toastError, toastInfo, toastSuccess } from '../components/toast.js';

const ENV_GROUP_LABELS = {
  discord: 'Koneksi Discord',
  ai: 'Model & Endpoint AI',
  image: 'Pembuatan & Edit Gambar',
  access: 'Otoritas & Filter Channel Awal',
  prompt: 'System Prompt',
  memory: 'Memori Jangka Panjang',
  chat: 'Konteks Percakapan',
  music: 'Musik (yt-dlp & ffmpeg)',
  ipc: 'Internal IPC Socket',
  panel: 'Server Control Panel',
};

function cloneObj(o) {
  return JSON.parse(JSON.stringify(o || {}));
}

export function mountSettingsView(container, { onLogout }) {
  let destroyed = false;
  let activeSubTab = 'bot'; // 'bot' | 'env' | 'security'

  // Settings state
  let settingsHash = null;
  let serverSettings = null;
  let draftSettings = null;
  let envDefaults = {};
  let channelsMap = new Map();
  let botMembersMap = new Map();

  // Env state
  let envHash = null;
  let envUpdatedAt = null;
  let envItems = [];
  // Map<key, { mode: 'keep'|'replace'|'clear', value: string }>
  let envDraft = new Map();

  // Audit entries for security tab
  let auditEntries = [];

  const root = el('div');
  const subtabSlot = el('div');
  const restartBannerSlot = el('div');
  const bodySlot = el('div');

  function updateSettingsDirty() {
    if (!serverSettings || !draftSettings) {
      setDirtySection('settings', false);
      return false;
    }
    const dirty = JSON.stringify(serverSettings) !== JSON.stringify(draftSettings);
    setDirtySection('settings', dirty);
    return dirty;
  }

  function isEnvDirty() {
    for (const item of envItems) {
      const d = envDraft.get(item.key);
      if (!d) continue;
      if (item.isSecret) {
        if (d.mode === 'replace' || d.mode === 'clear') return true;
      } else {
        if ((d.value ?? '') !== (item.value ?? '')) return true;
      }
    }
    return false;
  }

  function updateEnvDirty() {
    const dirty = isEnvDirty();
    setDirtySection('env', dirty);
    return dirty;
  }

  function buildCurrentMaskedEnvText() {
    return (
      envItems
        .map((it) => {
          if (it.isSecret) {
            return `${it.key}=${it.isSet ? '••••••••••••' : ''}`;
          }
          return `${it.key}=${it.value ?? ''}`;
        })
        .join('\n') + '\n'
    );
  }

  function renderLocalRestartBanner() {
    const { bot, panel } = appState.restartFlags;
    if (!bot && !panel) {
      mount(restartBannerSlot);
      return;
    }

    mount(
      restartBannerSlot,
      el(
        'div',
        { className: 'alert-banner is-crimson mb-4' },
        el(
          'div',
          { className: 'alert-banner-copy' },
          icon('alert', 18),
          el(
            'div',
            null,
            bot
              ? el('div', null, el('strong', null, 'Restart Bot Diperlukan: '), 'Variabel .env untuk proses bot telah diubah.')
              : null,
            panel
              ? el(
                  'div',
                  { className: bot ? 'mt-2' : '' },
                  el('strong', null, 'Restart Panel Diperlukan: '),
                  'Konfigurasi server panel berubah; restart proses aisyah-panel agar berlaku.'
                )
              : null
          )
        ),
        el(
          'div',
          { className: 'alert-banner-actions' },
          bot
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger btn-sm',
                  onClick: async () => {
                    const ok = await confirmDialog({
                      eyebrow: 'RESTART BOT SEKARANG',
                      title: 'Restart Bot Discord?',
                      message: 'Bot akan di-restart agar perubahan variabel .env langsung aktif.',
                      confirmLabel: 'Ya, Restart Bot',
                      danger: true,
                    });
                    if (!ok) return;
                    try {
                      await apiPost('/api/system/bot/restart', { confirm: true });
                      setRestartFlags({ bot: false });
                      renderLocalRestartBanner();
                      toastSuccess('Bot berhasil di-restart dengan konfigurasi .env terbaru.');
                    } catch (err) {
                      toastError(err.message);
                    }
                  },
                },
                icon('refresh', 14),
                'Restart Bot Sekarang'
              )
            : null,
          panel
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm',
                  onClick: () => {
                    setRestartFlags({ panel: false });
                    renderLocalRestartBanner();
                  },
                },
                'Tutup Pengingat Panel'
              )
            : null
        )
      )
    );
  }

  function renderSubTabs() {
    const tabs = [
      { id: 'bot', label: 'PENGATURAN BOT' },
      { id: 'env', label: 'ENVIRONMENT (.ENV)' },
      { id: 'security', label: 'KEAMANAN PANEL' },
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

  function renderBotSettingsTab() {
    if (!draftSettings) {
      mount(bodySlot, el('div', { className: 'paper-card muted-text' }, 'Memuat settings.json…'));
      return;
    }

    const dirtyBadge = el(
      'span',
      {
        className: 'badge badge-crimson-solid',
        hidden: !updateSettingsDirty(),
      },
      'BELUM DISIMPAN'
    );

    const saveBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled: !updateSettingsDirty(),
        onClick: () => saveSettings(false),
      },
      icon('check', 14),
      'Simpan Pengaturan'
    );

    const refreshDirtyUi = () => {
      const dirty = updateSettingsDirty();
      dirtyBadge.hidden = !dirty;
      saveBtn.disabled = !dirty;
    };

    const modeSelect = el(
      'select',
      {
        onChange: () => {
          draftSettings.chat.allowedChannelMode = modeSelect.value;
          refreshDirtyUi();
        },
      },
      el('option', { value: 'all', selected: draftSettings.chat.allowedChannelMode === 'all' }, 'all — Semua channel (kecuali ignoredChannelIds)'),
      el('option', { value: 'whitelist', selected: draftSettings.chat.allowedChannelMode === 'whitelist' }, 'whitelist — Hanya channel di allowedChannelIds'),
      el('option', { value: 'blacklist', selected: draftSettings.chat.allowedChannelMode === 'blacklist' }, 'blacklist — Blokir channel di ignoredChannelIds')
    );

    const allowedPicker = createChannelPicker({
      initialIds: draftSettings.chat.allowedChannelIds,
      multiple: true,
      label: 'Allowed Channel IDs (Mode Whitelist)',
      help: 'Daftar channel Discord tempat Aisyah diizinkan merespons saat mode whitelist aktif.',
      channelMap: channelsMap,
      onChange: (ids) => {
        draftSettings.chat.allowedChannelIds = ids;
        refreshDirtyUi();
      },
    });

    const ignoredPicker = createChannelPicker({
      initialIds: draftSettings.chat.ignoredChannelIds,
      multiple: true,
      label: 'Ignored Channel IDs (Blacklist)',
      help: 'Channel yang selalu diabaikan oleh Aisyah pada semua mode.',
      channelMap: channelsMap,
      onChange: (ids) => {
        draftSettings.chat.ignoredChannelIds = ids;
        refreshDirtyUi();
      },
    });

    if (!Array.isArray(draftSettings.chat.allowedBotUserIds)) {
      draftSettings.chat.allowedBotUserIds = [];
    }
    if (draftSettings.chat.botMaxConsecutiveReplies === undefined) {
      draftSettings.chat.botMaxConsecutiveReplies = 3;
    }

    const botWhitelistPicker = createBotWhitelistPicker({
      initialIds: draftSettings.chat.allowedBotUserIds,
      label: 'Whitelist Bot Discord (allowedBotUserIds)',
      help: 'Daftar User ID bot Discord yang diizinkan mendapat balasan saat men-tag Aisyah. Kosong = semua bot lain diabaikan. Webhook, diri sendiri, dan akses admin tetap diblokir.',
      memberMap: botMembersMap,
      onChange: (ids) => {
        draftSettings.chat.allowedBotUserIds = ids;
        refreshDirtyUi();
      },
    });

    function numField({ label, value, min, max, help = '', onVal }) {
      const inp = el('input', {
        type: 'number',
        min: String(min),
        max: String(max),
        step: '1',
        className: 'mono',
        value: String(value),
      });
      inp.addEventListener('input', () => {
        const parsed = Number.parseInt(inp.value, 10);
        if (Number.isFinite(parsed)) {
          onVal(parsed);
          refreshDirtyUi();
        }
      });
      return el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label' }, label, el('span', { className: 'mono muted-text' }, `${min}–${max}`)),
        inp,
        help ? el('p', { className: 'field-help' }, help) : null
      );
    }

    const modelOverrideInput = el('input', {
      type: 'text',
      maxLength: '120',
      className: 'mono',
      value: draftSettings.chat.openaiModelOverride || '',
      placeholder: envDefaults.openaiModel
        ? `Kosong = ikuti .env (${envDefaults.openaiModel})`
        : 'Kosong = ikuti OPENAI_MODEL dari .env',
      onInput: () => {
        draftSettings.chat.openaiModelOverride = modelOverrideInput.value.trim();
        refreshDirtyUi();
      },
    });

    const musicControlsCheckbox = el('input', {
      type: 'checkbox',
      className: 'switch-input',
      checked: Boolean(draftSettings.music.controlsEnabled),
      onChange: () => {
        draftSettings.music.controlsEnabled = musicControlsCheckbox.checked;
        refreshDirtyUi();
      },
    });

    async function saveSettings(forceOverwrite = false) {
      try {
        const payload = {
          chat: draftSettings.chat,
          memory: draftSettings.memory,
          media: draftSettings.media,
          confirmations: draftSettings.confirmations,
          music: draftSettings.music,
          ...(forceOverwrite ? {} : { expectedHash: settingsHash }),
        };
        const res = await apiPut('/api/settings', payload);
        if (destroyed) return;
        settingsHash = res.sha256;
        serverSettings = cloneObj(res.settings);
        draftSettings = cloneObj(res.settings);
        refreshDirtyUi();
        renderBotSettingsTab();
        toastSuccess('Pengaturan bot berhasil disimpan dan langsung aktif tanpa restart.');
      } catch (err) {
        if (err.status === 409 || err.code === 'CONFLICT_MODIFIED') {
          const fresh = await apiGet('/api/settings').catch(() => null);
          const choice = await conflictDialog({
            targetName: 'data/settings.json',
            serverText: fresh ? `${JSON.stringify(fresh.settings, null, 2)}\n` : '',
            draftText: `${JSON.stringify(draftSettings, null, 2)}\n`,
            serverUpdatedAt: err.details?.serverUpdatedAt || fresh?.updatedAt,
          });
          if (choice === 'reload') {
            await loadSettingsData();
          } else if (choice === 'overwrite') {
            await saveSettings(true);
          }
          return;
        }
        toastError(err.message);
      }
    }

    mount(
      bodySlot,
      el(
        'div',
        { className: 'flex-between mb-4' },
        el(
          'div',
          { className: 'flex-row' },
          dirtyBadge,
          el('span', { className: 'muted-text mono' }, `sha256:${String(settingsHash || '').slice(0, 10)}`)
        ),
        el(
          'div',
          { className: 'flex-row' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () =>
                openBackupDrawer({
                  target: 'settings',
                  targetLabel: 'settings.json',
                  getCurrentContent: () => `${JSON.stringify(draftSettings || {}, null, 2)}\n`,
                  onRestored: () => loadSettingsData(),
                }),
            },
            icon('history', 14),
            'Riwayat Backup'
          ),
          saveBtn
        )
      ),
      el(
        'div',
        { className: 'two-col-grid' },
        el(
          'section',
          { className: 'paper-card form-stack' },
          el(
            'div',
            { className: 'paper-card-head' },
            el('h2', { className: 'section-title' }, 'Percakapan & AI Runtime')
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Mode Filter Channel'),
            modeSelect
          ),
          allowedPicker.element,
          ignoredPicker.element,
          numField({
            label: 'Maks Riwayat Pesan (maxHistoryMessages)',
            value: draftSettings.chat.maxHistoryMessages,
            min: 0,
            max: 50,
            help: `Default .env: ${envDefaults.maxHistoryMessages ?? 10}`,
            onVal: (v) => {
              draftSettings.chat.maxHistoryMessages = v;
            },
          }),
          numField({
            label: 'Maks Putaran Tool AI (maxToolRounds)',
            value: draftSettings.chat.maxToolRounds,
            min: 1,
            max: 20,
            onVal: (v) => {
              draftSettings.chat.maxToolRounds = v;
            },
          }),
          numField({
            label: 'Timeout Request AI (aiTimeoutMs)',
            value: draftSettings.chat.aiTimeoutMs,
            min: 5000,
            max: 300000,
            help: `Dalam milidetik. Default .env: ${envDefaults.aiTimeoutMs ?? 60000} ms`,
            onVal: (v) => {
              draftSettings.chat.aiTimeoutMs = v;
            },
          }),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label' }, 'Override Model OpenAI'),
            modelOverrideInput,
            el('p', { className: 'field-help' }, 'Isi nama model khusus jika ingin mengganti OPENAI_MODEL secara live.')
          )
        ),
        el(
          'div',
          { className: 'form-stack' },
          el(
            'section',
            { className: 'paper-card form-stack' },
            el(
              'div',
              { className: 'paper-card-head' },
              el('h2', { className: 'section-title' }, 'Memori, Media & Konfirmasi')
            ),
            numField({
              label: 'Kapasitas Maks Memori (memory.maxEntries)',
              value: draftSettings.memory.maxEntries,
              min: 10,
              max: 1000,
              help: `Default .env: ${envDefaults.memoryMaxEntries ?? 100}`,
              onVal: (v) => {
                draftSettings.memory.maxEntries = v;
              },
            }),
            numField({
              label: 'Cooldown Gambar (media.imageCooldownSeconds)',
              value: draftSettings.media.imageCooldownSeconds,
              min: 0,
              max: 3600,
              help: `Jeda dalam detik (0 = tanpa cooldown). Default .env: ${envDefaults.imageCooldownSeconds ?? 60}s`,
              onVal: (v) => {
                draftSettings.media.imageCooldownSeconds = v;
              },
            }),
            numField({
              label: 'TTL Tombol Konfirmasi (confirmations.ttlSeconds)',
              value: draftSettings.confirmations.ttlSeconds,
              min: 10,
              max: 600,
              help: 'Durasi tombol konfirmasi Yes/No aktif di Discord sebelum kadaluwarsa.',
              onVal: (v) => {
                draftSettings.confirmations.ttlSeconds = v;
              },
            })
          ),
          el(
            'section',
            { className: 'paper-card form-stack' },
            el(
              'div',
              { className: 'paper-card-head' },
              el('h2', { className: 'section-title' }, 'Pemutar Musik Discord')
            ),
            el(
              'div',
              { className: 'flex-between' },
              el(
                'div',
                null,
                el('div', { className: 'card-title' }, 'Tampilkan Tombol Kontrol Musik'),
                el('p', { className: 'field-help' }, 'Menampilkan tombol Pause, Skip, Stop, Loop, Queue pada pesan pemutar lagu.')
              ),
              el(
                'label',
                { className: 'switch-control' },
                musicControlsCheckbox,
                el('span', { className: 'switch-track' }, el('span', { className: 'switch-thumb' }))
              )
            ),
            numField({
              label: 'Volume Bawaan (music.defaultVolume %)',
              value: draftSettings.music.defaultVolume,
              min: 0,
              max: 150,
              onVal: (v) => {
                draftSettings.music.defaultVolume = v;
              },
            }),
            numField({
              label: 'Maks Ukuran Antrean (music.maxQueueSize)',
              value: draftSettings.music.maxQueueSize,
              min: 1,
              max: 200,
              onVal: (v) => {
                draftSettings.music.maxQueueSize = v;
              },
            }),
            numField({
              label: 'Maks Impor Playlist (music.maxPlaylistImport)',
              value: draftSettings.music.maxPlaylistImport,
              min: 1,
              max: 50,
              onVal: (v) => {
                draftSettings.music.maxPlaylistImport = v;
              },
            })
          ),
          el(
            'section',
            { className: 'paper-card form-stack' },
            el(
              'div',
              { className: 'paper-card-head' },
              el('h2', { className: 'section-title' }, 'Interaksi Bot Lain (Whitelist)')
            ),
            botWhitelistPicker.element,
            numField({
              label: 'Maks Balasan Beruntun Antar-Bot (botMaxConsecutiveReplies)',
              value: draftSettings.chat.botMaxConsecutiveReplies,
              min: 1,
              max: 10,
              help: 'Rem anti-loop: jumlah balasan beruntun maksimal ke bot whitelist di satu channel sebelum menunggu pesan member manusia.',
              onVal: (v) => {
                draftSettings.chat.botMaxConsecutiveReplies = v;
              },
            })
          )
        )
      )
    );
  }

  function renderEnvTab() {
    if (envItems.length === 0) {
      mount(bodySlot, el('div', { className: 'paper-card muted-text' }, 'Memuat konfigurasi .env…'));
      return;
    }

    const dirtyBadge = el(
      'span',
      {
        className: 'badge badge-crimson-solid',
        hidden: !updateEnvDirty(),
      },
      'BELUM DISIMPAN'
    );

    const saveEnvBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled: !updateEnvDirty(),
        onClick: () => saveEnv(false),
      },
      icon('check', 14),
      'Simpan .env'
    );

    const refreshDirty = () => {
      const dirty = updateEnvDirty();
      dirtyBadge.hidden = !dirty;
      saveEnvBtn.disabled = !dirty;
    };

    const grouped = new Map();
    for (const item of envItems) {
      if (!grouped.has(item.group)) grouped.set(item.group, []);
      grouped.get(item.group).push(item);
    }

    const groupCards = [...grouped.entries()].map(([groupKey, items]) => {
      const rowNodes = items.map((item) => {
        const draftEntry = envDraft.get(item.key) || {
          mode: 'keep',
          value: item.isSecret ? '' : item.value || '',
        };

        const badges = el(
          'div',
          { className: 'flex-row mt-2' },
          item.required ? el('span', { className: 'badge badge-crimson-outline' }, 'WAJIB') : null,
          item.isSecret ? el('span', { className: 'badge badge-solid' }, icon('lock', 11), 'RAHASIA') : null,
          item.requiresBotRestart ? el('span', { className: 'badge' }, 'BOT RESTART') : null,
          item.requiresPanelRestart ? el('span', { className: 'badge' }, 'PANEL RESTART') : null
        );

        let controlWrap;
        if (item.isSecret) {
          if (draftEntry.mode === 'replace') {
            let showPlain = false;
            const secretInput = el('input', {
              type: 'password',
              className: 'mono',
              value: draftEntry.value,
              autocomplete: 'new-password',
              placeholder: `Masukkan nilai baru untuk ${item.key}…`,
              onInput: () => {
                draftEntry.value = secretInput.value;
                refreshDirty();
              },
            });

            const eyeBtn = el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                'aria-label': 'Tampilkan nilai baru',
                onClick: () => {
                  showPlain = !showPlain;
                  secretInput.type = showPlain ? 'text' : 'password';
                },
              },
              icon('eye', 14)
            );

            const cancelReplaceBtn = el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                onClick: () => {
                  draftEntry.mode = 'keep';
                  draftEntry.value = '';
                  refreshDirty();
                  renderEnvTab();
                },
              },
              'Batal Ganti'
            );

            controlWrap = el(
              'div',
              { className: 'form-stack' },
              el('div', { className: 'input-row' }, secretInput, eyeBtn, cancelReplaceBtn),
              el(
                'p',
                { className: 'field-help' },
                'Mode ganti nilai aktif. Jika dibatalkan, nilai rahasia lama di server tetap dipertahankan (dikirim sebagai null).'
              )
            );
          } else if (draftEntry.mode === 'clear') {
            controlWrap = el(
              'div',
              { className: 'flex-between linen-card' },
              el('span', { className: 'badge badge-crimson-solid' }, 'AKAN DIKOSONGKAN SAAT SIMPAN'),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-sm',
                  onClick: () => {
                    draftEntry.mode = 'keep';
                    draftEntry.value = '';
                    refreshDirty();
                    renderEnvTab();
                  },
                },
                'Batalkan'
              )
            );
          } else {
            const maskedDisplay = el('input', {
              type: 'text',
              className: 'mono',
              readOnly: true,
              value: item.isSet ? item.maskedValue || '••••••••••••' : '',
              placeholder: '(Belum diatur)',
              'aria-label': `${item.key} tersimpan`,
            });

            const replaceBtn = el(
              'button',
              {
                type: 'button',
                className: 'btn btn-sm',
                onClick: () => {
                  draftEntry.mode = 'replace';
                  draftEntry.value = '';
                  refreshDirty();
                  renderEnvTab();
                },
              },
              'Ganti Nilai'
            );

            const clearOptionalBtn =
              !item.required && item.isSet
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-danger-outline btn-sm',
                      onClick: () => {
                        draftEntry.mode = 'clear';
                        draftEntry.value = '';
                        refreshDirty();
                        renderEnvTab();
                      },
                    },
                    'Kosongkan'
                  )
                : null;

            controlWrap = el(
              'div',
              { className: 'form-stack' },
              el(
                'div',
                { className: 'input-row' },
                el(
                  'span',
                  { className: item.isSet ? 'badge badge-solid' : 'badge' },
                  item.isSet ? 'TERSIMPAN' : 'KOSONG'
                ),
                maskedDisplay,
                replaceBtn,
                clearOptionalBtn
              ),
              el(
                'p',
                { className: 'field-help' },
                'Nilai rahasia tidak pernah dikirim ke browser. Default mengirim null agar nilai di .env tidak tertimpa.'
              )
            );
          }
        } else {
          const textInput = el('input', {
            type: 'text',
            className: 'mono',
            value: draftEntry.value,
            placeholder: item.required ? 'Wajib diisi…' : 'Opsional…',
            onInput: () => {
              draftEntry.value = textInput.value;
              refreshDirty();
            },
          });
          controlWrap = el('div', null, textInput);
        }

        return el(
          'div',
          { className: 'env-row' },
          el(
            'div',
            null,
            el('div', { className: 'mono tool-name-main' }, item.key),
            badges
          ),
          controlWrap
        );
      });

      return el(
        'section',
        { className: 'paper-card env-group-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el('h2', { className: 'section-title' }, ENV_GROUP_LABELS[groupKey] || groupKey.toUpperCase())
        ),
        ...rowNodes
      );
    });

    async function saveEnv(forceOverwrite = false) {
      const updates = {};
      for (const item of envItems) {
        const d = envDraft.get(item.key);
        if (!d) continue;
        if (item.isSecret) {
          if (d.mode === 'replace') {
            const val = String(d.value || '').trim();
            if (item.required && !val) {
              toastError(`Variabel wajib ${item.key} tidak boleh kosong saat mengganti nilai.`);
              return;
            }
            updates[item.key] = val;
          } else if (d.mode === 'clear') {
            updates[item.key] = '';
          } else {
            updates[item.key] = null;
          }
        } else {
          const nextVal = String(d.value ?? '').trim();
          const prevVal = String(item.value ?? '').trim();
          if (nextVal !== prevVal) {
            updates[item.key] = nextVal;
          }
        }
      }

      try {
        const res = await apiPut('/api/env', {
          updates,
          ...(forceOverwrite ? {} : { expectedHash: envHash }),
        });
        if (destroyed) return;
        envHash = res.sha256;
        envUpdatedAt = res.updatedAt;
        envItems = res.items || [];
        syncEnvDraftFromItems();
        updateEnvDirty();

        if (res.requiresBotRestart || res.requiresPanelRestart) {
          setRestartFlags({
            bot: appState.restartFlags.bot || Boolean(res.requiresBotRestart),
            panel: appState.restartFlags.panel || Boolean(res.requiresPanelRestart),
          });
          renderLocalRestartBanner();
        }

        renderEnvTab();
        toastSuccess('Berkas .env berhasil diperbarui secara aman.');
      } catch (err) {
        if (err.status === 409 || err.code === 'CONFLICT_MODIFIED') {
          const choice = await conflictDialog({
            targetName: '.env',
            serverText: buildCurrentMaskedEnvText(),
            draftText: '(Perubahan .env lokal — nilai rahasia tetap disamarkan)',
            serverUpdatedAt: err.details?.serverUpdatedAt,
          });
          if (choice === 'reload') {
            await loadEnvData();
          } else if (choice === 'overwrite') {
            await saveEnv(true);
          }
          return;
        }
        toastError(err.message);
      }
    }

    mount(
      bodySlot,
      el(
        'div',
        { className: 'flex-between mb-4' },
        el(
          'div',
          { className: 'flex-row' },
          dirtyBadge,
          el(
            'span',
            { className: 'muted-text mono' },
            `sha256:${String(envHash || '').slice(0, 10)} · ${formatTimestamp(envUpdatedAt)}`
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
              onClick: () =>
                openBackupDrawer({
                  target: 'env',
                  targetLabel: '.env (Masked)',
                  getCurrentContent: buildCurrentMaskedEnvText,
                  onRestored: () => loadEnvData(),
                }),
            },
            icon('history', 14),
            'Riwayat Backup'
          ),
          saveEnvBtn
        )
      ),
      ...groupCards
    );
  }

  function renderSecurityTab() {
    const sess = appState.session;
    const currentPassInput = el('input', {
      type: 'password',
      autocomplete: 'current-password',
      required: true,
      placeholder: 'Password saat ini…',
    });
    const newPassInput = el('input', {
      type: 'password',
      autocomplete: 'new-password',
      required: true,
      minLength: '10',
      placeholder: 'Minimal 10 karakter…',
    });
    const confirmPassInput = el('input', {
      type: 'password',
      autocomplete: 'new-password',
      required: true,
      minLength: '10',
      placeholder: 'Ulangi password baru…',
    });

    const errLine = el('p', { className: 'field-error', hidden: true });
    const changeBtn = el(
      'button',
      { type: 'submit', className: 'btn btn-primary' },
      icon('lock', 14),
      'Perbarui Password Panel'
    );

    const passForm = el(
      'form',
      {
        className: 'form-stack',
        onSubmit: async (ev) => {
          ev.preventDefault();
          errLine.hidden = true;
          const cur = currentPassInput.value;
          const next = newPassInput.value;
          const conf = confirmPassInput.value;

          if (!cur) {
            errLine.hidden = false;
            errLine.textContent = 'Password saat ini wajib diisi.';
            return;
          }
          if (next.length < 10) {
            errLine.hidden = false;
            errLine.textContent = 'Password baru minimal 10 karakter.';
            return;
          }
          if (next !== conf) {
            errLine.hidden = false;
            errLine.textContent = 'Konfirmasi password baru tidak cocok.';
            return;
          }

          changeBtn.disabled = true;
          try {
            const res = await apiPost('/api/auth/change-password', {
              currentPassword: cur,
              newPassword: next,
            });
            if (res?.csrfToken) {
              setCsrfToken(res.csrfToken);
            }
            currentPassInput.value = '';
            newPassInput.value = '';
            confirmPassInput.value = '';
            toastSuccess('Password panel diperbarui dan token CSRF sesi telah dirotasi.');
          } catch (err) {
            errLine.hidden = false;
            errLine.textContent = err.message;
          } finally {
            changeBtn.disabled = false;
          }
        },
      },
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label' }, 'Password Saat Ini'),
        currentPassInput
      ),
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label' }, 'Password Baru (min 10 karakter)'),
        newPassInput
      ),
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label' }, 'Ulangi Password Baru'),
        confirmPassInput
      ),
      errLine,
      changeBtn
    );

    const auditRows = (auditEntries || []).map((a) =>
      el(
        'tr',
        null,
        el('td', { className: 'mono' }, formatTimestamp(a.ts)),
        el('td', null, a.actor || 'admin'),
        el('td', { className: 'mono' }, a.action || '—'),
        el('td', { className: 'mono' }, a.target || '—'),
        el(
          'td',
          null,
          el(
            'span',
            { className: a.status === 'ok' ? 'badge badge-solid' : 'badge badge-crimson-outline' },
            a.status || 'ok'
          )
        )
      )
    );

    mount(
      bodySlot,
      el(
        'div',
        { className: 'two-col-grid mb-5' },
        el(
          'section',
          { className: 'paper-card' },
          el('div', { className: 'paper-card-head' }, el('h2', { className: 'section-title' }, 'Ganti Password Panel')),
          passForm
        ),
        el(
          'section',
          { className: 'paper-card form-stack' },
          el('div', { className: 'paper-card-head' }, el('h2', { className: 'section-title' }, 'Informasi Sesi Aktif')),
          el('div', { className: 'flex-between' }, el('span', { className: 'label-nippo' }, 'Akun'), el('span', { className: 'mono' }, sess.user?.sub || 'admin')),
          el('div', { className: 'flex-between' }, el('span', { className: 'label-nippo' }, 'Role'), el('span', { className: 'badge badge-solid' }, sess.user?.role || 'super_admin')),
          el('div', { className: 'flex-between' }, el('span', { className: 'label-nippo' }, 'Mode Auth'), el('span', { className: 'mono' }, sess.authMode || 'local')),
          el('div', { className: 'flex-between' }, el('span', { className: 'label-nippo' }, 'TOTP 2FA'), el('span', { className: 'mono' }, sess.totpRequired ? 'Aktif' : 'Nonaktif')),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger-outline mt-3',
              onClick: async () => {
                try {
                  await apiPost('/api/auth/logout', {});
                } catch {
                  // Tetap bersihkan sesi lokal
                }
                clearSessionState();
                toastInfo('Anda telah keluar dari panel.');
                onLogout?.();
              },
            },
            icon('logout', 15),
            'Logout dari Panel'
          )
        )
      ),
      el(
        'section',
        { className: 'paper-card' },
        el(
          'div',
          { className: 'paper-card-head' },
          el('h2', { className: 'section-title' }, 'Riwayat Audit Keamanan (30 Terakhir)'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-xs',
              onClick: () => loadSecurityAudit(),
            },
            icon('refresh', 13),
            'Segarkan'
          )
        ),
        auditRows.length > 0
          ? el(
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
                    el('th', null, 'Aktor'),
                    el('th', null, 'Aksi'),
                    el('th', null, 'Target'),
                    el('th', null, 'Status')
                  )
                ),
                el('tbody', null, ...auditRows)
              )
            )
          : el('p', { className: 'muted-text' }, 'Belum ada log audit.')
      )
    );
  }

  function syncEnvDraftFromItems() {
    envDraft = new Map();
    for (const item of envItems) {
      envDraft.set(item.key, {
        mode: 'keep',
        value: item.isSecret ? '' : item.value || '',
      });
    }
  }

  function renderActiveTab() {
    if (activeSubTab === 'bot') renderBotSettingsTab();
    else if (activeSubTab === 'env') renderEnvTab();
    else renderSecurityTab();
  }

  async function loadSettingsData() {
    const res = await apiGet('/api/settings');
    if (destroyed) return;
    settingsHash = res.sha256;
    serverSettings = cloneObj(res.settings);
    draftSettings = cloneObj(res.settings);
    envDefaults = res.envDefaults || {};
    updateSettingsDirty();
    if (activeSubTab === 'bot') renderBotSettingsTab();
  }

  async function loadEnvData() {
    const res = await apiGet('/api/env');
    if (destroyed) return;
    envHash = res.sha256;
    envUpdatedAt = res.updatedAt;
    envItems = res.items || [];
    syncEnvDraftFromItems();
    updateEnvDirty();
    if (activeSubTab === 'env') renderEnvTab();
  }

  async function loadSecurityAudit() {
    const res = await apiGet('/api/system/audit?limit=30').catch(() => ({ entries: [] }));
    if (destroyed) return;
    auditEntries = res.entries || [];
    if (activeSubTab === 'security') renderSecurityTab();
  }

  async function loadAll() {
    try {
      await Promise.all([loadSettingsData(), loadEnvData(), loadSecurityAudit()]);
      const botIds = draftSettings?.chat?.allowedBotUserIds || [];
      Promise.all([resolveChannelsMap(), resolveMembersMap(botIds)]).then(([cMap, mMap]) => {
        if (destroyed) return;
        channelsMap = cMap;
        botMembersMap = mMap;
        if (activeSubTab === 'bot' && !updateSettingsDirty()) {
          renderBotSettingsTab();
        }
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
        el('p', { className: 'eyebrow-pill' }, '06 / KONFIGURASI & KEAMANAN'),
        el('h1', { className: 'page-title' }, 'SETTINGS & .ENV'),
        el(
          'p',
          { className: 'editorial-lead mt-2' },
          'Atur perilaku runtime bot secara live, kelola variabel .env tanpa menimpa secret, dan perbarui password panel.'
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
            onClick: () => loadAll(),
          },
          icon('refresh', 14),
          'Segarkan Semua'
        )
      )
    ),
    restartBannerSlot,
    subtabSlot,
    bodySlot
  );

  mount(container, root);
  renderLocalRestartBanner();
  renderSubTabs();
  renderActiveTab();
  loadAll();

  return () => {
    destroyed = true;
    setDirtySection('settings', false);
    setDirtySection('env', false);
  };
}
