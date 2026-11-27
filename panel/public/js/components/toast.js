import { el } from '../dom.js';
import { icon } from './icons.js';

const MAX_TOASTS = 4;

export function showToast({ title = '', message = '', tone = 'neutral', durationMs = 4200 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  while (root.children.length >= MAX_TOASTS) {
    root.firstElementChild?.remove();
  }

  const cls =
    tone === 'error'
      ? 'toast-item is-error'
      : tone === 'success'
        ? 'toast-item is-success'
        : 'toast-item';

  let timer = null;
  const remove = () => {
    if (timer) clearTimeout(timer);
    node.remove();
  };

  const node = el(
    'div',
    { className: cls, role: tone === 'error' ? 'alert' : 'status' },
    el(
      'div',
      null,
      title ? el('div', { className: 'label-nippo' }, title) : null,
      el('div', null, message)
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'btn btn-ghost btn-xs',
        'aria-label': 'Tutup notifikasi',
        onClick: remove,
      },
      icon('close', 14)
    )
  );

  root.appendChild(node);
  if (durationMs > 0) {
    timer = setTimeout(remove, durationMs);
  }
}

export function toastSuccess(message, title = 'Berhasil') {
  showToast({ title, message, tone: 'success', durationMs: 3600 });
}

export function toastError(message, title = 'Terjadi Kendala') {
  showToast({ title, message, tone: 'error', durationMs: 6000 });
}

export function toastInfo(message, title = 'Informasi') {
  showToast({ title, message, tone: 'neutral', durationMs: 4200 });
}
