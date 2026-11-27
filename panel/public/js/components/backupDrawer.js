import { apiGet, apiPost } from '../api.js';
import { renderDiffView } from '../diff.js';
import { el, formatBytes, formatTimestamp, mount } from '../dom.js';
import { icon } from './icons.js';
import { confirmDialog } from './modal.js';
import { toastError, toastSuccess } from './toast.js';

export function closeBackupDrawer() {
  const root = document.getElementById('drawer-root');
  if (root) root.replaceChildren();
}

export async function openBackupDrawer({
  target,
  targetLabel = target,
  getCurrentContent,
  onRestored = null,
} = {}) {
  const root = document.getElementById('drawer-root');
  if (!root) return;

  const prevFocus = document.activeElement;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    closeBackupDrawer();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      prevFocus.focus();
    }
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const bodyEl = el('div', { className: 'drawer-body' });
  const footEl = el(
    'div',
    { className: 'drawer-foot' },
    el('button', { type: 'button', className: 'btn', onClick: close }, 'Tutup')
  );

  const panel = el(
    'aside',
    { className: 'drawer-panel', role: 'dialog', 'aria-modal': 'true' },
    el(
      'div',
      { className: 'drawer-head' },
      el(
        'div',
        null,
        el('p', { className: 'eyebrow-pill' }, `RIWAYAT BACKUP / ${String(target).toUpperCase()}`),
        el('h2', { className: 'section-title' }, `Snapshot ${targetLabel}`)
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          'aria-label': 'Tutup drawer backup',
          onClick: close,
        },
        icon('close', 16)
      )
    ),
    bodyEl,
    footEl
  );

  const backdrop = el(
    'div',
    {
      className: 'drawer-backdrop',
      onClick: (ev) => {
        if (ev.target === backdrop) close();
      },
    },
    panel
  );

  mount(root, backdrop);
  mount(bodyEl, el('div', { className: 'linen-card muted-text' }, 'Memuat daftar snapshot…'));

  let backups = [];
  let selectedId = null;
  let selectedDetail = null;
  let currentContentCache = '';

  async function loadList() {
    try {
      const res = await apiGet(`/api/backups?target=${encodeURIComponent(target)}`);
      backups = Array.isArray(res.backups) ? res.backups : [];
      if (backups.length === 0) {
        mount(
          bodyEl,
          el(
            'div',
            { className: 'linen-card' },
            el('h3', { className: 'card-title' }, 'Belum ada snapshot backup'),
            el(
              'p',
              { className: 'muted-text mt-2' },
              `Snapshot otomatis dibuat setiap kali ${targetLabel} diperbarui melalui panel.`
            )
          )
        );
        return;
      }
      renderState();
    } catch (err) {
      mount(
        bodyEl,
        el(
          'div',
          { className: 'alert-banner is-crimson' },
          el('div', { className: 'alert-banner-copy' }, icon('alert', 16), el('span', null, err.message))
        )
      );
    }
  }

  async function selectBackup(backupId) {
    selectedId = backupId;
    selectedDetail = null;
    renderState();
    try {
      const [detail, liveText] = await Promise.all([
        apiGet(`/api/backups/${encodeURIComponent(target)}/${encodeURIComponent(backupId)}`),
        Promise.resolve(getCurrentContent ? getCurrentContent() : ''),
      ]);
      if (selectedId !== backupId) return;
      selectedDetail = detail;
      currentContentCache = typeof liveText === 'string' ? liveText : '';
      renderState();
    } catch (err) {
      toastError(err.message);
    }
  }

  async function handleRestore(backupId) {
    const confirmed = await confirmDialog({
      eyebrow: 'ROLLBACK SNAPSHOT',
      title: `Pulihkan ${targetLabel}?`,
      message: `Versi aktif saat ini akan disimpan terlebih dahulu sebagai safety backup otomatis sebelum diganti dengan snapshot ${backupId}.`,
      confirmLabel: 'Ya, Pulihkan Versi Ini',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const result = await apiPost(
        `/api/backups/${encodeURIComponent(target)}/${encodeURIComponent(backupId)}/restore`,
        { confirm: true }
      );
      const safetyMsg = result.safetyBackupId
        ? ` Safety backup dibuat: ${result.safetyBackupId}.`
        : '';
      toastSuccess(`${targetLabel} berhasil dipulihkan dari ${backupId}.${safetyMsg}`);
      close();
      if (onRestored) {
        await onRestored(result);
      }
    } catch (err) {
      toastError(err.message);
    }
  }

  function renderState() {
    const listWrap = el('div', { className: 'mb-4' });
    for (const b of backups) {
      const isSelected = b.id === selectedId;
      listWrap.appendChild(
        el(
          'div',
          { className: isSelected ? 'backup-item is-selected' : 'backup-item' },
          el(
            'div',
            null,
            el('div', { className: 'mono' }, formatTimestamp(b.createdAt)),
            el(
              'div',
              { className: 'muted-text mono' },
              `${b.id} · ${formatBytes(b.sizeBytes)} · sha256:${String(b.sha256 || '').slice(0, 8)}`
            )
          ),
          el(
            'div',
            { className: 'flex-row' },
            el(
              'button',
              {
                type: 'button',
                className: isSelected ? 'btn btn-primary btn-xs' : 'btn btn-xs',
                onClick: () => selectBackup(b.id),
              },
              isSelected ? 'Sedang Dibuka' : 'Lihat Diff'
            )
          )
        )
      );
    }

    const detailWrap = el('div', { className: 'mt-4' });
    if (selectedId && !selectedDetail) {
      detailWrap.appendChild(
        el('div', { className: 'linen-card muted-text' }, 'Memuat isi snapshot & menghitung diff…')
      );
    } else if (selectedDetail) {
      detailWrap.appendChild(
        el(
          'div',
          { className: 'paper-card' },
          el(
            'div',
            { className: 'paper-card-head' },
            el(
              'div',
              null,
              el('h3', { className: 'card-title' }, 'Perbandingan Redline'),
              el(
                'p',
                { className: 'muted-text' },
                'Baris merah (−) akan diganti oleh baris hitam (+) dari snapshot terpilih.'
              )
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger btn-sm',
                onClick: () => handleRestore(selectedDetail.id),
              },
              icon('history', 14),
              'Pulihkan Versi Ini'
            )
          ),
          selectedDetail.masked
            ? el(
                'div',
                { className: 'alert-banner mb-3' },
                el(
                  'div',
                  { className: 'alert-banner-copy' },
                  icon('lock', 16),
                  el(
                    'span',
                    null,
                    'Snapshot .env disamarkan (MASKED) demi keamanan. Pemulihan tetap menggunakan nilai asli yang tersimpan di server.'
                  )
                )
              )
            : null,
          renderDiffView(currentContentCache, selectedDetail.content || '')
        )
      );
    }

    mount(bodyEl, listWrap, detailWrap);
  }

  await loadList();
}
