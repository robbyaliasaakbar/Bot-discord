import { el, mount } from '../dom.js';
import { renderDiffView } from '../diff.js';
import { icon } from './icons.js';

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.replaceChildren();
}

export function openModal({
  eyebrow = 'KONFIRMASI',
  title = '',
  bodyNodes = [],
  actions = [],
  wide = false,
  crimson = false,
  onClose = null,
} = {}) {
  const root = document.getElementById('modal-root');
  if (!root) return () => {};

  const prevFocus = document.activeElement;

  const cleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    closeModal();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      prevFocus.focus();
    }
    if (onClose) onClose();
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      cleanup();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const dialog = el(
    'div',
    {
      className: [
        'modal-dialog',
        wide ? 'is-wide' : '',
        crimson ? 'is-crimson' : '',
      ].filter(Boolean).join(' '),
      role: 'dialog',
      'aria-modal': 'true',
    },
    el(
      'div',
      { className: 'modal-head' },
      el(
        'div',
        null,
        eyebrow ? el('p', { className: 'eyebrow-pill' }, eyebrow) : null,
        el('h2', { className: 'section-title' }, title)
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          'aria-label': 'Tutup dialog',
          onClick: cleanup,
        },
        icon('close', 16)
      )
    ),
    el('div', { className: 'modal-body' }, ...bodyNodes),
    actions.length > 0 ? el('div', { className: 'modal-foot' }, ...actions) : null
  );

  const backdrop = el(
    'div',
    {
      className: 'overlay-backdrop',
      onClick: (ev) => {
        if (ev.target === backdrop) cleanup();
      },
    },
    dialog
  );

  mount(root, backdrop);
  const firstBtn = dialog.querySelector('button:not([aria-label="Tutup dialog"]), input, textarea');
  firstBtn?.focus?.();
  return cleanup;
}

export function confirmDialog({
  eyebrow = 'KONFIRMASI AKSI',
  title = 'Lanjutkan tindakan ini?',
  message = '',
  extraWarning = '',
  confirmLabel = 'Ya, Lanjutkan',
  cancelLabel = 'Batal',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeFn();
      resolve(val);
    };

    const bodyNodes = [
      message ? el('p', { className: 'editorial-lead' }, message) : null,
      extraWarning
        ? el(
            'div',
            { className: 'alert-banner is-crimson mt-3' },
            el('div', { className: 'alert-banner-copy' }, icon('alert', 16), el('span', null, extraWarning))
          )
        : null,
    ].filter(Boolean);

    const closeFn = openModal({
      eyebrow,
      title,
      crimson: danger,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
      bodyNodes,
      actions: [
        el('button', { type: 'button', className: 'btn', onClick: () => finish(false) }, cancelLabel),
        el(
          'button',
          {
            type: 'button',
            className: danger ? 'btn btn-danger' : 'btn btn-primary',
            onClick: () => finish(true),
          },
          confirmLabel
        ),
      ],
    });
  });
}

/**
 * Modal resolusi konflik 409 CONFLICT_MODIFIED.
 * Mengembalikan 'reload' | 'overwrite' | 'cancel'
 */
export function conflictDialog({
  targetName = 'berkas',
  serverText = '',
  draftText = '',
  serverUpdatedAt = null,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      closeFn();
      resolve(choice);
    };

    const bodyNodes = [
      el(
        'div',
        { className: 'alert-banner is-crimson mb-3' },
        el(
          'div',
          { className: 'alert-banner-copy' },
          icon('alert', 18),
          el(
            'div',
            null,
            el('strong', null, `Berkas ${targetName} telah berubah di disk oleh proses lain.`),
            serverUpdatedAt
              ? el('div', { className: 'muted-text mono mt-2' }, `Pembaruan server: ${serverUpdatedAt}`)
              : null
          )
        )
      ),
      el('p', { className: 'muted-text mb-2' }, 'Perbandingan versi server (merah) vs draft Anda (hitam):'),
      renderDiffView(serverText, draftText),
    ];

    const copyBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn',
        onClick: async () => {
          try {
            await navigator.clipboard.writeText(String(draftText ?? ''));
            copyBtn.textContent = 'Draft Tersalin';
          } catch {
            copyBtn.textContent = 'Gagal Menyalin';
          }
        },
      },
      'Salin Draft'
    );

    const closeFn = openModal({
      eyebrow: '409 / KONFLIK BERKAS',
      title: `Konflik Suntingan — ${targetName}`,
      wide: true,
      crimson: true,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve('cancel');
        }
      },
      bodyNodes,
      actions: [
        copyBtn,
        el(
          'button',
          { type: 'button', className: 'btn', onClick: () => finish('reload') },
          'Muat Ulang Versi Server'
        ),
        el(
          'button',
          { type: 'button', className: 'btn btn-danger', onClick: () => finish('overwrite') },
          'Timpa Paksa'
        ),
      ],
    });
  });
}
