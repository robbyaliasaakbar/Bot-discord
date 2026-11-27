// State dan CSRF token hanya hidup di memori JS (tidak pernah disimpan ke Web Storage).
let csrfTokenMemory = null;
let activeEventSource = null;
let unauthorizedHandler = null;

const listeners = new Set();

export const appState = {
  session: {
    loaded: false,
    authenticated: false,
    authMode: 'local',
    oauth2Enabled: false,
    totpRequired: false,
    authConfigured: true,
    user: null,
  },
  activeRoute: 'overview',
  overview: null,
  dirtySections: new Set(),
  restartFlags: {
    bot: false,
    panel: false,
  },
};

export function subscribeState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitStateChange(reason = 'update') {
  for (const fn of listeners) {
    try {
      fn(appState, reason);
    } catch {
      // Abaikan listener error agar sinkronisasi UI tidak putus
    }
  }
}

export function getCsrfToken() {
  return csrfTokenMemory;
}

export function setCsrfToken(token) {
  csrfTokenMemory = token ? String(token) : null;
}

export function setSessionState(data = {}) {
  appState.session = {
    loaded: true,
    authenticated: Boolean(data.authenticated),
    authMode: data.authMode || appState.session.authMode || 'local',
    oauth2Enabled: Boolean(data.oauth2Enabled),
    totpRequired: Boolean(data.totpRequired),
    authConfigured: data.authConfigured !== false,
    user: data.user || null,
  };
  if (data.csrfToken !== undefined) {
    setCsrfToken(data.csrfToken);
  } else if (!appState.session.authenticated) {
    setCsrfToken(null);
  }
  emitStateChange('session');
}

export function clearSessionState() {
  setCsrfToken(null);
  closeActiveLogStream();
  appState.dirtySections.clear();
  appState.restartFlags.bot = false;
  appState.restartFlags.panel = false;
  appState.overview = null;
  appState.session = {
    ...appState.session,
    loaded: true,
    authenticated: false,
    user: null,
  };
  emitStateChange('session');
}

export function setOverviewState(overview) {
  appState.overview = overview || null;
  emitStateChange('overview');
}

export function setDirtySection(sectionKey, isDirty) {
  if (isDirty) {
    appState.dirtySections.add(sectionKey);
  } else {
    appState.dirtySections.delete(sectionKey);
  }
  emitStateChange('dirty');
}

export function clearAllDirty() {
  if (appState.dirtySections.size === 0) return;
  appState.dirtySections.clear();
  emitStateChange('dirty');
}

export function hasAnyDirty() {
  return appState.dirtySections.size > 0;
}

export function setRestartFlags({ bot, panel } = {}) {
  if (typeof bot === 'boolean') appState.restartFlags.bot = bot;
  if (typeof panel === 'boolean') appState.restartFlags.panel = panel;
  emitStateChange('restart');
}

export function registerActiveLogStream(es) {
  closeActiveLogStream();
  activeEventSource = es || null;
}

export function closeActiveLogStream() {
  if (activeEventSource) {
    try {
      activeEventSource.close();
    } catch {
      // ignore
    }
    activeEventSource = null;
  }
}

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = typeof fn === 'function' ? fn : null;
}

export function triggerUnauthorized() {
  clearSessionState();
  if (unauthorizedHandler) {
    unauthorizedHandler();
  }
}
