import { apiGet, apiPost } from './api.js';
import { el, mount } from './dom.js';
import {
  appState,
  clearAllDirty,
  clearSessionState,
  closeActiveLogStream,
  hasAnyDirty,
  setOverviewState,
  setRestartFlags,
  setSessionState,
  setUnauthorizedHandler,
  subscribeState,
} from './state.js';
import { closeBackupDrawer } from './components/backupDrawer.js';
import { icon } from './components/icons.js';
import { closeModal, confirmDialog } from './components/modal.js';
import { toastError, toastInfo, toastSuccess } from './components/toast.js';
import { mountChatView } from './views/chatView.js';
import { mountLoginView } from './views/loginView.js';
import { mountMemoryView } from './views/memoryView.js';
import { mountOverviewView } from './views/overviewView.js';
import { mountPermissionsView } from './views/permissionsView.js';
import { mountPromptView } from './views/promptView.js';
import { mountSettingsView } from './views/settingsView.js';

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', mobileLabel: 'Overview', num: '01', iconName: 'overview' },
  { id: 'chat', label: 'Chat', mobileLabel: 'Chat', num: '02', iconName: 'chat' },
  { id: 'permissions', label: 'Akses', mobileLabel: 'Akses', num: '03', iconName: 'shield' },
  { id: 'prompt', label: 'Prompt', mobileLabel: 'Prompt', num: '04', iconName: 'prompt' },
  { id: 'memory', label: 'Memori', mobileLabel: 'Memori', num: '05', iconName: 'memory' },
  { id: 'settings', label: 'Setelan', mobileLabel: 'Setelan', num: '06', iconName: 'settings' },
];

const VALID_AUTH_ROUTES = new Set(NAV_ITEMS.map((n) => n.id));

let currentRoute = null;
let currentViewUnmount = null;
let shellMounted = false;
let suppressHashGuard = false;
let confirmingNav = false;

// Shell element refs
let mainContentEl = null;
let topbarStatusSlot = null;
let topbarDirtySlot = null;
let topbarCrumbEl = null;
let globalRestartBannerSlot = null;
let sidebarLinks = new Map();
let mobileLinks = new Map();
let sidebarFooterMetaEl = null;

function parseHashRoute() {
  const raw = String(window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
  const seg = raw.split('/')[0];
  if (seg === 'login') return 'login';
  if (VALID_AUTH_ROUTES.has(seg)) return seg;
  return 'overview';
}

function setHashSilently(route) {
  const nextHash = `#/${route}`;
  if (window.location.hash !== nextHash) {
    suppressHashGuard = true;
    window.location.hash = nextHash;
    queueMicrotask(() => {
      suppressHashGuard = false;
    });
  }
}

function createBotStatusPill(overview) {
  const bot = overview?.bot;
  if (!bot) {
    return el(
      'span',
      { className: 'status-pill is-connecting' },
      el('span', { className: 'status-glyph' }),
      'MEMERIKSA'
    );
  }
  if (!bot.online) {
    return el(
      'span',
      { className: 'status-pill is-offline' },
      el('span', { className: 'status-glyph' }),
      'BOT OFFLINE'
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
    `BOT ONLINE${bot.pingMs !== null ? ` · ${bot.pingMs}ms` : ''}`
  );
}

function syncShellChrome() {
  if (!shellMounted) return;

  for (const [id, link] of sidebarLinks.entries()) {
    link.className = id === currentRoute ? 'sidebar-link is-active' : 'sidebar-link';
  }
  for (const [id, link] of mobileLinks.entries()) {
    link.className = id === currentRoute ? 'mobile-nav-link is-active' : 'mobile-nav-link';
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === currentRoute);
  if (topbarCrumbEl && activeNav) {
    topbarCrumbEl.textContent = `${activeNav.num} / ${activeNav.label.toUpperCase()}`;
  }

  if (topbarStatusSlot) {
    mount(topbarStatusSlot, createBotStatusPill(appState.overview));
  }

  if (topbarDirtySlot) {
    if (hasAnyDirty()) {
      mount(
        topbarDirtySlot,
        el('span', { className: 'badge badge-crimson-solid' }, el('span', { className: 'dirty-dot' }), 'BELUM DISIMPAN')
      );
    } else {
      mount(topbarDirtySlot);
    }
  }

  if (sidebarFooterMetaEl) {
    const userLabel = appState.session.user?.sub || 'admin';
    const roleLabel = appState.session.user?.role || 'super_admin';
    mount(
      sidebarFooterMetaEl,
      el('span', { className: 'mono' }, userLabel),
      el('span', { className: 'badge' }, roleLabel)
    );
  }

  if (globalRestartBannerSlot) {
    const { bot, panel } = appState.restartFlags;
    if (!bot && !panel) {
      mount(globalRestartBannerSlot);
      return;
    }
    mount(
      globalRestartBannerSlot,
      el(
        'div',
        { className: 'alert-banner is-crimson alert-banner-global' },
        el(
          'div',
          { className: 'alert-banner-copy' },
          icon('alert', 16),
          el(
            'div',
            null,
            bot ? el('span', null, 'Perubahan .env membutuhkan restart bot. ') : null,
            panel ? el('span', null, 'Konfigurasi panel berubah; restart proses aisyah-panel.') : null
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
                  className: 'btn btn-danger btn-xs',
                  onClick: async () => {
                    const ok = await confirmDialog({
                      eyebrow: 'RESTART BOT',
                      title: 'Restart Bot Sekarang?',
                      message: 'Bot akan di-restart agar perubahan .env aktif.',
                      confirmLabel: 'Restart Bot',
                      danger: true,
                    });
                    if (!ok) return;
                    try {
                      await apiPost('/api/system/bot/restart', { confirm: true });
                      setRestartFlags({ bot: false });
                      toastSuccess('Bot berhasil di-restart.');
                    } catch (err) {
                      toastError(err.message);
                    }
                  },
                },
                icon('refresh', 13),
                'Restart Bot Sekarang'
              )
            : null
        )
      )
    );
  }
}

function unmountCurrentView() {
  if (typeof currentViewUnmount === 'function') {
    try {
      currentViewUnmount();
    } catch {
      // ignore cleanup errors
    }
    currentViewUnmount = null;
  }
  closeActiveLogStream();
  closeBackupDrawer();
  closeModal();
}

function buildShell() {
  const appRoot = document.getElementById('app');
  if (!appRoot) return;

  sidebarLinks = new Map();
  mobileLinks = new Map();

  const navNodes = NAV_ITEMS.map((item) => {
    const link = el(
      'a',
      {
        href: `#/${item.id}`,
        className: 'sidebar-link',
        onClick: (ev) => {
          ev.preventDefault();
          navigateTo(item.id);
        },
      },
      el(
        'span',
        { className: 'sidebar-link-main' },
        icon(item.iconName, 16),
        el('span', null, item.label)
      ),
      el('span', { className: 'mono muted-text' }, item.num)
    );
    sidebarLinks.set(item.id, link);
    return link;
  });

  const mobileNavNodes = NAV_ITEMS.map((item) => {
    const link = el(
      'a',
      {
        href: `#/${item.id}`,
        className: 'mobile-nav-link',
        onClick: (ev) => {
          ev.preventDefault();
          navigateTo(item.id);
        },
      },
      icon(item.iconName, 18),
      el('span', null, item.mobileLabel)
    );
    mobileLinks.set(item.id, link);
    return link;
  });

  sidebarFooterMetaEl = el('div', { className: 'sidebar-meta-line' });
  topbarStatusSlot = el('div');
  topbarDirtySlot = el('div');
  topbarCrumbEl = el('span', { className: 'topbar-route-crumb' }, '01 / OVERVIEW');
  globalRestartBannerSlot = el('div');
  mainContentEl = el('main', { id: 'main-content', className: 'atelier-content' });

  const sidebar = el(
    'aside',
    { className: 'atelier-sidebar', 'aria-label': 'Navigasi Utama' },
    el(
      'div',
      { className: 'sidebar-brand' },
      el(
        'div',
        { className: 'sidebar-brand-row' },
        el('span', { className: 'brand-heading' }, 'AISYAH'),
        el('span', { className: 'badge badge-solid' }, 'ATELIER')
      ),
      el('span', { className: 'sidebar-sub' }, 'Control Panel Lokal')
    ),
    el('nav', { className: 'sidebar-nav' }, ...navNodes),
    el(
      'div',
      { className: 'sidebar-footer' },
      sidebarFooterMetaEl,
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm btn-block',
          onClick: handleLogoutClick,
        },
        icon('logout', 14),
        'Logout'
      )
    )
  );

  const topbar = el(
    'header',
    { className: 'atelier-topbar' },
    el(
      'div',
      { className: 'topbar-left' },
      el('span', { className: 'topbar-brand-mobile' }, 'AISYAH'),
      topbarCrumbEl
    ),
    el(
      'div',
      { className: 'topbar-right' },
      topbarDirtySlot,
      topbarStatusSlot
    )
  );

  const mobileNav = el(
    'nav',
    { className: 'mobile-bottom-nav', 'aria-label': 'Navigasi Mobile' },
    ...mobileNavNodes
  );

  const shell = el(
    'div',
    { className: 'atelier-shell' },
    sidebar,
    el(
      'div',
      { className: 'atelier-main-wrap' },
      topbar,
      globalRestartBannerSlot,
      mainContentEl
    ),
    mobileNav
  );

  mount(appRoot, shell);
  shellMounted = true;
}

async function handleLogoutClick() {
  if (hasAnyDirty()) {
    const proceed = await confirmDialog({
      eyebrow: 'PERUBAHAN BELUM DISIMPAN',
      title: 'Keluar Tanpa Menyimpan?',
      message: 'Masih ada perubahan yang belum disimpan di halaman ini.',
      confirmLabel: 'Tetap Logout',
      danger: true,
    });
    if (!proceed) return;
  }
  try {
    await apiPost('/api/auth/logout', {});
  } catch {
    // ignore
  }
  clearSessionState();
  toastInfo('Anda telah logout.');
  renderRoute('login');
}

async function confirmDiscardIfDirty() {
  if (!hasAnyDirty() || confirmingNav) return true;
  confirmingNav = true;
  try {
    const ok = await confirmDialog({
      eyebrow: 'PERUBAHAN BELUM DISIMPAN',
      title: 'Tinggalkan Halaman Ini?',
      message: 'Ada perubahan yang belum disimpan dan akan hilang jika Anda berpindah halaman.',
      confirmLabel: 'Tinggalkan Halaman',
      cancelLabel: 'Tetap di Sini',
      danger: true,
    });
    if (ok) {
      clearAllDirty();
    }
    return ok;
  } finally {
    confirmingNav = false;
  }
}

async function navigateTo(targetRoute) {
  if (targetRoute === currentRoute) return;
  if (currentRoute && currentRoute !== 'login') {
    const ok = await confirmDiscardIfDirty();
    if (!ok) return;
  }
  renderRoute(targetRoute);
}

function renderRoute(requestedRoute) {
  const authenticated = Boolean(appState.session.authenticated);
  const route = !authenticated
    ? 'login'
    : requestedRoute === 'login'
      ? 'overview'
      : VALID_AUTH_ROUTES.has(requestedRoute)
        ? requestedRoute
        : 'overview';

  if (route === currentRoute && (route === 'login' ? !shellMounted : shellMounted)) {
    setHashSilently(route);
    return;
  }

  unmountCurrentView();
  currentRoute = route;
  appState.activeRoute = route;
  setHashSilently(route);

  const appRoot = document.getElementById('app');
  if (!appRoot) return;

  if (route === 'login') {
    shellMounted = false;
    currentViewUnmount = mountLoginView(appRoot, {
      onSuccess: async () => {
        await refreshOverviewQuietly();
        renderRoute('overview');
      },
    });
    return;
  }

  if (!shellMounted) {
    buildShell();
  }
  syncShellChrome();

  switch (route) {
    case 'overview':
      currentViewUnmount = mountOverviewView(mainContentEl);
      break;
    case 'chat':
      currentViewUnmount = mountChatView(mainContentEl, {
        onNavigate: (target) => navigateTo(target),
      });
      break;
    case 'permissions':
      currentViewUnmount = mountPermissionsView(mainContentEl);
      break;
    case 'prompt':
      currentViewUnmount = mountPromptView(mainContentEl);
      break;
    case 'memory':
      currentViewUnmount = mountMemoryView(mainContentEl);
      break;
    case 'settings':
      currentViewUnmount = mountSettingsView(mainContentEl, {
        onLogout: () => renderRoute('login'),
      });
      break;
  }
}

async function refreshOverviewQuietly() {
  try {
    const ov = await apiGet('/api/system/overview');
    setOverviewState(ov);
  } catch {
    // ignore
  }
}

function renderBootError(message) {
  const appRoot = document.getElementById('app');
  if (!appRoot) return;
  mount(
    appRoot,
    el(
      'main',
      { className: 'login-stage' },
      el(
        'section',
        { className: 'login-monolith' },
        el('p', { className: 'eyebrow-pill' }, 'AKSES DITOLAK / KONEKSI'),
        el('h1', { className: 'brand-heading mb-3' }, 'AISYAH'),
        el(
          'div',
          { className: 'alert-banner is-crimson' },
          el('div', { className: 'alert-banner-copy' }, icon('alert', 18), el('span', null, message))
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-block',
            onClick: () => window.location.reload(),
          },
          'Coba Muat Ulang'
        )
      )
    )
  );
}

async function bootstrap() {
  subscribeState(() => syncShellChrome());

  setUnauthorizedHandler(() => {
    shellMounted = false;
    currentRoute = null;
    renderRoute('login');
  });

  window.addEventListener('beforeunload', (ev) => {
    if (hasAnyDirty()) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });

  window.addEventListener('hashchange', async () => {
    if (suppressHashGuard) return;
    const nextRoute = parseHashRoute();
    if (nextRoute === currentRoute) return;

    if (currentRoute && currentRoute !== 'login' && hasAnyDirty()) {
      const prevRoute = currentRoute;
      setHashSilently(prevRoute);
      const ok = await confirmDiscardIfDirty();
      if (!ok) return;
    }
    renderRoute(nextRoute);
  });

  try {
    const session = await apiGet('/api/auth/session', { skipAuthRedirect: true });
    setSessionState(session);
    const initialRoute = parseHashRoute();
    if (session.authenticated) {
      await refreshOverviewQuietly();
      renderRoute(initialRoute === 'login' ? 'overview' : initialRoute);
    } else {
      renderRoute('login');
    }
  } catch (err) {
    renderBootError(err.message || 'Gagal memeriksa sesi panel.');
  }
}

bootstrap();
