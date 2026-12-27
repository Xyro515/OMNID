const { powerMonitor } = require('electron');
const { defaults, parsePersonalization } = require('./personalization.cjs');
const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, safeStorage, screen, session } = require('electron');
const { openStore } = require('./storage.cjs');
const { openProfiles, createFilter } = require('./privacy.cjs');
const { installPanic } = require('./panic.cjs');
const { openPrivate } = require('./private.cjs');
const { bindEditing } = require('./editing.cjs');
const { randomUUID } = require('node:crypto');
const filters = new Map();
const privateTransfers = new Set();
let profiles, cleanup, pendingRestart, quitAttempt;
let hidden = () => false;
const { createIconCache } = require('./icon-cache.cjs');
let iconCache;
const { createServices } = require('./services.cjs');
const { createResourceSampler } = require('./resources.cjs');
const { createUpdater } = require('./windows-update.cjs');
const { version, updatePublisher } = require('../package.json');
const updater = createUpdater({ version, publisher: updatePublisher, packaged: app.isPackaged }, dialog);
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { address, canRun, newTab, newWorkspace, opensTab, pageURL, pinnedCount, providerURL, reopenURL,
  permissionOrigin, usableWorkspace } = require('./core.cjs');

const chromeFile = path.join(__dirname, 'index.html');
const chromeURL = pathToFileURL(chromeFile).href;
const pathStorage = process.platform === 'win32' ? safeStorage : undefined;
const securePreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  experimentalFeatures: false,
};

const titleBarColors = { graphite: '#101014', midnight: '#0b1321', plum: '#191120' };

function titleBarOverlay(theme) {
  return { height: 46, color: titleBarColors[theme], symbolColor: '#ececf5' };
}

let win;
let state;
let store;
let services;
const restoredTabs = new WeakSet();
let readyShellFrame;
let unsaved = false;
let pendingWindowBounds;
let visible;
const previousURLs = new WeakMap();
let managing = false;
let providerFocus;
const views = new Map();
const workspaceSessions = new Map();
const workspaceContents = new Map();
const closingContents = new WeakMap();
const popupTitles = new WeakMap();
const workspaceChanges = new Set();
const tabActivity = new WeakMap();
const childPopups = new WeakMap();
const pendingSuspensions = new WeakSet();
const suspensionClosing = new WeakSet();
const sampleResources = createResourceSampler(() => app.getAppMetrics());

function freshState() {
  const personal = newWorkspace('Personal');
  const work = newWorkspace('Work', 1);
  return { active: personal.id, searchEngine: 'google', workspaces: [personal, work] };
}

function save(nextState) {
  // A failed load has a retry target, but only successful navigations belong in restoration.
  store.save({
    ...nextState,
    workspaces: nextState.workspaces.map(workspace => ({
      ...workspace,
      tabs: workspace.tabs.map(tab => previousURLs.has(tab) ? { ...tab, url: previousURLs.get(tab) } : tab),
    })),
  });
  unsaved = false;
  iconCache?.schedule();
}

function reportWriteFailure() {
  dialog.showErrorBox('OMNID couldn’t save changes',
    'Check free disk space and access to your profile. Try the action again. Some changes may be lost on restart.');
}

function trySave(nextState) {
  try {
    save(nextState);
    return true;
  } catch {
    const notify = !unsaved && !pendingWindowBounds;
    unsaved = true;
    if (notify) reportWriteFailure();
    return false;
  }
}

function trySaveWindow(bounds) {
  try {
    store.saveWindow(bounds);
    pendingWindowBounds = undefined;
    return true;
  } catch {
    const notify = !unsaved && !pendingWindowBounds;
    pendingWindowBounds = bounds;
    if (notify) reportWriteFailure();
    return false;
  }
}

function trustedShellFrame() {
  if (!win || win.isDestroyed()) return;
  const contents = win.webContents;
  if (contents.isDestroyed() || contents.isCrashed()) return;
  const frame = contents.mainFrame;
  if (frame && !frame.isDestroyed() && !frame.detached && frame.url === chromeURL) return frame;
}

function sendToShell(channel, ...args) {
  if (readyShellFrame && readyShellFrame === trustedShellFrame()) readyShellFrame.send(channel, ...args);
}

function publish(persist = false) {
  if (persist) trySave(state);
  if (split && !validPair(currentWorkspace())) {
    split = undefined;
    attach(visible);
    layout();
  }
  sendToShell('state', shellState());
}

function currentWorkspace() {
  return state.workspaces.find(workspace => workspace.id === state.active);
}

function workspaceSession(workspace) {
  if (!workspaceSessions.has(workspace.id)) {
    const partition = session.fromPartition('persist:workspace-' + workspace.id);
    services.install(partition, workspace);
    const filter = createFilter(path.join(profiles.directory, 'shield-' + workspace.id + '.json'));
    filter.install(partition);
    filters.set(workspace.id, filter);
    workspaceSessions.set(workspace.id, partition);
  }
  return workspaceSessions.get(workspace.id);
}

function keepProviderShellFocus() {
  if (providerFocus) providerFocus.keepShellFocus = true;
}

function focusAddress() {
  keepProviderShellFocus();
  win.focus();
  win.webContents.focus();
  sendToShell('focus-address');
}

function bindShortcuts(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || win.isDestroyed()) return;
    if (contents === win.webContents) keepProviderShellFocus();
    if (managing || input.meta || input.isComposing) return;
    if (contents !== win.webContents && contents !== visible?.webContents) return;
    const workspace = currentWorkspace();
    const index = workspace.tabs.findIndex(tab => tab.id === workspace.active);
    const tab = workspace.tabs[index];
    const key = input.key.toLowerCase();
    const plain = !input.control && !input.alt && !input.shift;
    const ctrl = input.control && !input.alt;
    const alt = input.alt && !input.control && !input.shift;
    let action;
    if (ctrl && input.shift && key === 'a') {
      action = () => { win.webContents.focus(); sendToShell('organizer-open'); };
    } else if (plain && key === 'f6' && companion) {
      action = () => {
        const id = split.ids.find(id => id !== workspace.active);
        if (perform('select', id)) visible.webContents.focus();
      };
    } else if (ctrl && key === 'tab') {
      const step = input.shift ? -1 : 1;
      const count = workspace.tabs.length;
      action = () => perform('select', workspace.tabs[(index + step + count) % count].id);
    } else if (ctrl && input.shift && (key === 'pageup' || key === 'pagedown')) {
      action = () => perform('move', { id: tab.id, toIndex: index + (key === 'pageup' ? -1 : 1) });
    } else if (ctrl && ['+', '=', '-', '0'].includes(key) && (!input.shift || key === '+')) {
      action = () => {
        if (!visible?.getVisible()) return;
        const page = visible.webContents;
        const step = key === '-' ? -1 : 1;
        page.setZoomLevel(key === '0' ? 0 : Math.min(8, Math.max(-7, page.getZoomLevel() + step)));
      };
    } else if (ctrl && !input.shift && /^[1-9]$/.test(key)) {
      const target = workspace.tabs[key === '9' ? workspace.tabs.length - 1 : Number(key) - 1];
      action = () => target && perform('select', target.id);
    } else if (ctrl && ((!input.shift && ['h', 'j', 'd'].includes(key)) || (input.shift && key === 'o'))) {
      action = () => {
        win.webContents.focus();
        sendToShell('library-open', { h: 'history', j: 'downloads', d: 'save', o: 'bookmarks' }[key]);
      };
    } else if (ctrl && !input.shift && key === ',') {
      action = () => {
        win.webContents.focus();
        sendToShell('settings-open');
      };
    } else if (input.shift && !input.control && !input.alt && key === 'escape') {
      action = () => {
        win.webContents.focus();
        sendToShell('resources-open');
      };
    } else if (ctrl && !input.shift && key === 'l') {
      action = focusAddress;
    } else if (ctrl && !input.shift && key === 't') {
      action = () => {
        if (perform('tab')) focusAddress();
      };
    } else if (ctrl && !input.shift && key === 'w') {
      action = () => perform('close', tab.id);
    } else if ((ctrl && !input.shift && key === 'r') || (plain && key === 'f5')) {
      action = () => perform('reload');
    } else if (alt && (key === 'arrowleft' || key === 'arrowright')) {
      action = () => perform(key === 'arrowleft' ? 'back' : 'forward');
    } else if (plain && key === 'escape' && tab.loading) {
      action = () => perform('stop');
    } else if (plain && key === 'f11') {
      action = () => win.setFullScreen(!win.isFullScreen());
    }
    if (action) {
      event.preventDefault();
      if (!input.isAutoRepeat) action();
    }
  });
}

function trackContents(workspace, contents) {
  if (!workspaceContents.has(workspace.id)) workspaceContents.set(workspace.id, new Set());
  const owned = workspaceContents.get(workspace.id);
  owned.add(contents);
  contents.once('destroyed', () => {
    owned.delete(contents);
    if (!owned.size) workspaceContents.delete(workspace.id);
  });
}

function closeContents(contents) {
  if (contents.isDestroyed()) return Promise.resolve();
  if (closingContents.has(contents)) return closingContents.get(contents);
  let onDestroyed;
  const closing = new Promise(resolve => {
    onDestroyed = resolve;
    contents.once('destroyed', onDestroyed);
  });
  closingContents.set(contents, closing);
  try {
    contents.close();
  } catch (error) {
    contents.removeListener('destroyed', onDestroyed);
    closingContents.delete(contents);
    return Promise.reject(error);
  }
  return closing;
}

function popupTitle(workspace, origin = 'Unknown origin') {
  const name = workspace.name.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ').trim() || 'Workspace';
  return `OMNID | ${origin} | ${name} [${workspace.id.slice(0, 8)}]`;
}

function protectPopupTitle(popup, workspace) {
  const page = popup.webContents;
  let origin;
  function refresh() {
    if (!popup.isDestroyed()) popup.setTitle(popupTitle(workspace, origin));
  }
  function commit(url) {
    // An initial about:blank frame can report an empty URL and an inherited origin.
    const blank = url === '' || /^about:blank(?:[?#]|$)/.test(url);
    const safe = pageURL(blank ? page.mainFrame?.origin : url);
    origin = safe && safe !== 'about:blank' ? new URL(safe).origin : undefined;
    refresh();
  }
  popupTitles.set(page, refresh);
  popup.on('page-title-updated', event => event.preventDefault());
  page.on('did-navigate', (_event, url) => commit(url));
  page.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) commit(url);
  });
  commit(page.getURL());
}

function deny(event) {
  event.preventDefault();
}

function protect(contents, workspace, partition, owner = win) {
  bindEditing(contents, owner, Menu, hidden);
  trackContents(workspace, contents);
  const shield = filters.get(workspace.id);
  shield.attach(contents);
  function ownsPage() {
    return usableWorkspace(workspace) && !contents.isDestroyed() && !closingContents.has(contents);
  }
  function guard(event, url) {
    if (!ownsPage() || !pageURL(event.url ?? url?.url ?? url)) event.preventDefault();
  }
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-attach-webview', deny);
  contents.setWindowOpenHandler(details => {
    const { url, disposition } = details;
    if (hidden() || !ownsPage() || !pageURL(url) || shield.popup(contents, url)) return { action: 'deny' };
    if (opensTab(details)) {
      if (workspaceChanges.has(workspace.id) || win.isDestroyed()) return { action: 'deny' };
      const foreground = disposition !== 'background-tab' && !managing && workspace === currentWorkspace() &&
        (owner !== win || visible?.webContents === contents || companion?.webContents === contents);
      const tab = newTab();
      if (!commitWorkspace(workspace, { ...workspace, tabs: [...workspace.tabs, tab],
        active: foreground ? tab.id : workspace.active })) return { action: 'deny' };
      return {
        action: 'allow', outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: { ...securePreferences, session: partition } },
        createWindow(options) {
          const view = tabView(workspace, tab, options);
          if (foreground) providerFocus = { tabId: tab.id, keepShellFocus: false };
          show();
          return view.webContents;
        },
      };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        title: popupTitle(workspace),
        frame: true,
        titleBarStyle: 'default',
        fullscreen: false,
        webPreferences: { ...securePreferences, session: partition },
      },
    };
  });
  contents.on('did-create-window', child => {
    const page = child.webContents;
    if (page.isDestroyed()) return;
    if (!childPopups.has(contents)) childPopups.set(contents, new Set());
    const children = childPopups.get(contents);
    children.add(page);
    page.once('destroyed', () => children.delete(page));
    if (!hidden() && ownsPage() && page.session === partition) {
      protect(page, workspace, partition, child);
      protectPopupTitle(child, workspace);
    } else {
      trackContents(workspace, page);
      closeContents(page).catch(() => {});
    }
  });
}

function resetTab(tab) {
  Object.assign(tab, { loading: false, canGoBack: false, canGoForward: false, error: null });
}

function tabView(workspace, tab, link) {
  if (views.has(tab.id)) return views.get(tab.id);
  const partition = workspaceSession(workspace);
  const view = new WebContentsView({
    ...(link?.webContents && { webContents: link.webContents }),
    webPreferences: { ...securePreferences, backgroundThrottling: true, session: partition },
  });
  const contents = view.webContents;
  views.set(tab.id, view);
  const activity = { navigation: 0, playing: 0 };
  tabActivity.set(view, activity);
  contents.on('media-started-playing', () => { activity.playing++; });
  contents.on('media-paused', () => { activity.playing = Math.max(0, activity.playing - 1); });
  protect(contents, workspace, partition);
  bindShortcuts(contents);
  trackIcon(contents, tab, isLive, () => {
    iconCache?.schedule();
    publish();
  });
  contents.on('focus', () => {
    if (!managing && companion === view && isLive() && workspace === currentWorkspace()) {
      if (!perform('select', tab.id)) visible?.webContents.focus();
    }
  });
  const paused = tab.error === 'interrupted' || tab.error === 'crashed';
  const restored = restoredTabs.delete(tab);
  let resuming = tab.suspended === true && !paused;
  let replay = restored && !paused ? tab.url : null;
  delete tab.suspended;
  if (!paused) resetTab(tab);
  view.setVisible(false);
  let pendingURL;
  let lastError = null;

  function isLive() {
    return !win.isDestroyed() && usableWorkspace(workspace) && views.get(tab.id) === view;
  }

  function commit(url, sameDocument = false) {
    activity.navigation++;
    if (!isLive() || !url || tab.error) return;
    const visit = !resuming && url !== 'about:blank' && url !== replay
      && (!sameDocument || reopenURL(url) !== reopenURL(tab.url));
    resuming = false;
    replay = null;
    const persist = previousURLs.delete(tab) || tab.url !== url || lastError !== null;
    tab.url = url;
    if (!sameDocument) stylePage(contents, workspace, url);
    tab.title = tabTitle(url, contents.getTitle());
    lastError = null;
    updateHistory(tab, contents);
    view.setVisible(url !== 'about:blank');
    focusProviderTab(tab);
    if (!sameDocument && url === pendingURL) pendingURL = undefined;
    publish(persist);
    if (visit) {
      try {
        store.library.visit(workspace.id, url);
      } catch {
        reportWriteFailure();
      }
    }
  }

  contents.on('did-start-navigation', details => {
    if (!details.isMainFrame) return;
    // Consent applies to this navigation, even if the next page keeps the same URL.
    activity.navigation++;
    if (!isLive() || details.isSameDocument) return;
    pendingURL = pageURL(details.url);
    tab.loading = true;
    tab.error = null;
    publish(false);
  });
  contents.on('did-redirect-navigation', details => {
    if (isLive() && details.isMainFrame && tab.loading) pendingURL = pageURL(details.url);
  });
  contents.on('did-navigate', (_event, url) => commit(pageURL(url)));
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) commit(pageURL(url), true);
  });
  contents.on('page-title-updated', (_event, title) => {
    if (!isLive() || tab.error || tab.url !== contents.getURL()) return;
    const nextTitle = tabTitle(tab.url, title);
    if (tab.title === nextTitle) return;
    tab.title = nextTitle;
    publish(false);
  });
  contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    const failedURL = pageURL(url);
    if (!isLive() || !isMainFrame || code === -3 || !tab.loading || !failedURL || failedURL !== pendingURL) return;
    if (providerFocus?.tabId === tab.id) providerFocus = undefined;
    pendingURL = undefined;
    if (!previousURLs.has(tab)) previousURLs.set(tab, tab.url);
    tab.url = failedURL;
    tab.title = tabTitle(failedURL);
    tab.error = code <= -200 && code > -300 ? 'certificate' : 'navigation';
    lastError = tab.error;
    tab.loading = false;
    updateHistory(tab, contents);
    view.setVisible(false);
    publish(false);
  });
  contents.on('did-stop-loading', () => {
    if (!isLive()) return;
    resuming = false;
    replay = null;
    if (providerFocus?.tabId === tab.id) providerFocus = undefined;
    // A cancelled retry or lazy restore can leave the page view hidden.
    if (!view.getVisible() && tab.url !== 'about:blank' && !tab.error) tab.error = lastError || 'navigation';
    pendingURL = undefined;
    tab.loading = false;
    updateHistory(tab, contents);
    publish(false);
  });
  contents.on('render-process-gone', (_event, details) => {
    if (!isLive() || details.reason === 'clean-exit') return;
    const selected = visible === view;
    closeTabView(tab.id);
    resetTab(tab);
    tab.url = reopenURL(previousURLs.get(tab) ?? tab.url) || 'about:blank';
    previousURLs.delete(tab);
    tab.title = tabTitle(tab.url);
    if (tab.url !== 'about:blank') tab.error = 'crashed';
    if (selected && win.isFocused()) win.webContents.focus();
    show();
  });
  // Chromium owns the initial request for an adopted link, including its referrer and POST body.
  if (!paused && !link) contents.loadURL(tab.url).catch(() => {});
  return view;
}

function tabTitle(url, title) {
  return url === 'about:blank' ? 'New tab' : title || new URL(url).host;
}

function updateHistory(tab, contents) {
  tab.canGoBack = contents.navigationHistory.canGoBack();
  tab.canGoForward = contents.navigationHistory.canGoForward();
}

const { organize, normalize } = require('./organization.cjs');
const { trackIcon } = require('./favicon.cjs');

let split;
let companion;

function validPair(workspace) {
  return split?.workspaceId === workspace.id && split.ids.includes(workspace.active) &&
    split.ids.every(id => workspace.tabs.some(tab => tab.id === id && !tab.error &&
      tab.url !== 'about:blank' && !suspensionClosing.has(views.get(id))));
}

const workspaceStyles = new WeakMap();
const pageStyles = new WeakMap();
function personalization(workspace) {
  if (!workspaceStyles.has(workspace)) {
    workspaceStyles.set(workspace, store.personalization?.(workspace.id) || defaults());
  }
  return workspaceStyles.get(workspace);
}

// Allow only packaged rules. Never interpret user input as CSS or JavaScript.
function stylePage(contents, workspace, url) {
  const settings = personalization(workspace);
  const previous = pageStyles.get(contents);
  const exempt = !url.startsWith('http') || settings.exceptions.includes(new URL(url).origin);
  const filters = { none: '', warm: 'sepia(.26)', mono: 'grayscale(1)' };
  const filter = exempt ? '' : filters[settings.shader];
  const dark = !exempt && settings.dark;
  const css = (dark ? `
    :root { color-scheme: dark !important; }
    html,body,main,article,section,form,dialog,table,td,th,pre,textarea,button,input,select,option {
      background-color:#191a22 !important; color:#f4f4fa !important; border-color:#707385 !important;
    }
    a:any-link { color:#94caff !important; }
    :focus-visible { outline:2px solid #73ebce !important; }
  ` : '') + (filter ? 'html { filter:' + filter + ' !important; }' : '');
  if (!css && !previous) return;
  const token = {};
  pageStyles.set(contents, token);
  const remove = key => {
    if (key && !contents.isDestroyed()) contents.removeInsertedCSS(key).catch(() => {});
  };
  remove(previous?.key);
  if (css) contents.insertCSS(css, { cssOrigin: 'user' }).then(key => {
    if (pageStyles.get(contents) === token) token.key = key;
    else remove(key);
  }).catch(() => {});
}

function shellState() {
  const owner = currentWorkspace();
  const site = URL.parse(activeTab(owner).url)?.origin;
  const shield = filters.get(owner.id)?.status(site);
  return { ...state, shieldMode: shield?.excepted ? 'excepted' : shield?.mode, personalization: personalization(currentWorkspace()),
    onBattery: powerMonitor?.isOnBatteryPower() ?? false, split: validPair(currentWorkspace()) ? split : null };
}

function splitCommand(workspace, arg) {
  if (!arg || arg.workspaceId !== workspace.id || workspaceChanges.has(workspace.id)) return false;
  const keys = Object.keys(arg).sort().join(',');
  if (keys === 'id,workspaceId') {
    if (arg.id === null) split = undefined;
    else {
      if (arg.id === workspace.active) return false;
      const prior = split;
      split = { workspaceId: workspace.id, ids: [workspace.active, arg.id], ratio: 50 };
      if (!validPair(workspace)) { split = prior; return false; }
    }
  } else if (keys === 'ratio,workspaceId' && validPair(workspace) &&
    Number.isInteger(arg.ratio) && arg.ratio >= 25 && arg.ratio <= 75) {
    split.ratio = arg.ratio;
  } else return false;
  show();
  return true;
}

function layout() {
  if (!visible) return;
  const [width, height] = win.getContentSize();
  const workspace = currentWorkspace();
  const x = workspace.vertical ? (width <= 800 ? 212 : 278) : 68;
  const bounds = { x, y: 98, width: Math.max(0, width - x), height: Math.max(0, height - 98) };
  if (!companion || !validPair(workspace)) return visible.setBounds(bounds);
  const left = Math.round((bounds.width - 12) * split.ratio / 100);
  views.get(split.ids[0]).setBounds({ ...bounds, width: left });
  views.get(split.ids[1]).setBounds({ ...bounds, x: x + left + 12, width: bounds.width - left - 12 });
}

function activeTab(workspace) {
  return workspace.tabs.find(tab => tab.id === workspace.active);
}

function activeView(workspace) {
  const view = tabView(workspace, activeTab(workspace));
  if (!suspensionClosing.has(view)) return view;
}

function attach(view, other) {
  const previous = [visible, companion];
  const next = [view, other];
  visible = view;
  companion = other;
  for (const old of previous) if (old && !next.includes(old)) win.contentView.removeChildView(old);
  for (const page of next) if (page && !previous.includes(page)) win.contentView.addChildView(page);
}

function focusProviderTab(tab) {
  if (providerFocus?.tabId !== tab.id || !visible || visible !== views.get(tab.id) || !visible.getVisible()) return;
  const { keepShellFocus } = providerFocus;
  providerFocus = undefined;
  const contents = visible.webContents;
  if (contents.isDestroyed() || !win.isFocused()) return;
  if (keepShellFocus) {
    // Chromium may focus the hidden view before reporting the first navigation commit.
    if (contents.isFocused()) win.webContents.focus();
  } else {
    contents.focus();
  }
}

function show() {
  if (win.isDestroyed()) return;
  const workspace = currentWorkspace();
  const tab = activeTab(workspace);
  if (providerFocus?.tabId !== tab.id) providerFocus = undefined;
  if (!validPair(workspace)) split = undefined;
  const other = split && workspace.tabs.find(t => split.ids.includes(t.id) && t !== tab);
  if (managing) attach(undefined);
  else attach(activeView(workspace), other ? tabView(workspace, other) : undefined);
  layout();
  focusProviderTab(tab);
  publish();
}

function releaseTabView(id) {
  if (providerFocus?.tabId === id) providerFocus = undefined;
  const view = views.get(id);
  views.delete(id);
  if (view && (visible === view || companion === view)) {
    split = undefined;
    attach(visible === view ? undefined : visible);
  }
  return view;
}

function closeTabView(id) {
  const view = releaseTabView(id);
  if (view) closeContents(view.webContents).catch(() => {});
}

function tabResourceState(workspace, tab, view, downloading) {
  const contents = view?.webContents;
  const live = contents && !contents.isDestroyed() && !closingContents.has(contents);
  if (tab.suspended) return { status: 'suspended', reason: 'Select to reload' };
  if (tab.error || (live && contents.isCrashed())) return { status: 'error', reason: 'Page needs a retry' };
  if (tab.loading || (live && contents.isLoading())) return { status: 'loading', reason: 'Page is loading' };
  if (tab.url === 'about:blank') return { status: 'blank', reason: 'Blank tab' };
  if (!live) return { status: 'unloaded', reason: 'Select to load' };
  if (tab.id === workspace.active || split?.ids.includes(tab.id)) return { status: 'active', reason: 'Selected tab' };

  let reason = null;
  if (tab.pinned) reason = 'Pinned tab';
  else if (contents.getURL() !== tab.url) reason = 'Page address is changing';
  else if (reopenURL(tab.url) !== tab.url) reason = 'Address cannot be safely reopened';
  else if (downloading) reason = 'Workspace has a download in progress';
  else if (tabActivity.get(view).playing || contents.isCurrentlyAudible()) reason = 'Playing media';
  else if (contents.isBeingCaptured()) reason = 'Page is being captured';
  else if (services.hasMediaAccess(contents)) reason = 'Protected by microphone/camera access';
  else if (childPopups.get(contents)?.size) reason = 'Tab has an open popup';
  return { status: 'inactive', reason };
}

function workspaceResources(workspace) {
  const { cpu, memory, processes, process: processMetrics } = sampleResources();
  const pids = new Map();
  const counts = new Map();
  for (const owned of workspaceContents.values()) {
    for (const contents of owned) {
      if (contents.isDestroyed() || contents.isCrashed()) continue;
      const pid = contents.getOSProcessId();
      if (!pid || pid < 0) continue;
      pids.set(contents, pid);
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
  }
  const downloading = services.busy(workspace.id);
  const tabs = workspace.tabs.map(tab => {
    const view = views.get(tab.id);
    const { status, reason } = tabResourceState(workspace, tab, view, downloading);
    const pid = pids.get(view?.webContents);
    const metric = processMetrics(pid);
    return {
      id: tab.id, status, reason: reason ?? (pendingSuspensions.has(tab) ? 'Suspension in progress' : null),
      cpu: metric?.cpu ?? null, memory: metric?.memory ?? null, shared: counts.get(pid) > 1,
    };
  });
  return { cpu, memory, processes, tabs };
}

function closeForSuspension(contents) {
  return new Promise(resolve => {
    function finish(closed) {
      contents.removeListener('destroyed', destroyed);
      contents.removeListener('will-prevent-unload', vetoed);
      resolve(closed);
    }
    const destroyed = () => finish(true);
    // Preventing the event's default action would override the page's veto.
    const vetoed = () => finish(false);
    contents.once('destroyed', destroyed);
    contents.once('will-prevent-unload', vetoed);
    try {
      contents.close({ waitForBeforeUnload: true });
    } catch {
      finish(false);
    }
  });
}

async function suspendTab(workspace, arg) {
  const tab = workspace.tabs.find(candidate => candidate.id === arg.tabId);
  const view = views.get(tab.id);
  function eligible() {
    return !win.isDestroyed() && currentWorkspace() === workspace && canRun(state, 'suspendTab', arg)
      && !workspaceChanges.has(workspace.id) && workspace.tabs.includes(tab) && views.get(tab.id) === view
      && tabResourceState(workspace, tab, view, services.busy(workspace.id)).reason === null;
  }
  if (pendingSuspensions.has(tab) || !eligible()) return false;
  const { navigation } = tabActivity.get(view);
  pendingSuspensions.add(tab);
  try {
    const warning = await dialog.showMessageBox(win, {
      type: 'warning', message: `Suspend tab ${workspace.tabs.indexOf(tab) + 1} on ${new URL(tab.url).host}?`,
      detail: 'You may lose unsaved work and back/forward history. Reopening this tab loads the page with a new GET request.',
      buttons: ['Cancel', 'Suspend'], defaultId: 0, cancelId: 0,
    }).catch(() => null);
    if (warning?.response !== 1 || !eligible() || tabActivity.get(view).navigation !== navigation) return false;

    suspensionClosing.add(view);
    const closed = await closeForSuspension(view.webContents);
    suspensionClosing.delete(view);
    if (views.get(tab.id) !== view) return false;
    if (closed) {
      releaseTabView(tab.id);
      resetTab(tab);
      tab.suspended = true;
    }
    if (!win.isDestroyed()) {
      if (currentWorkspace() === workspace && workspace.active === tab.id) show();
      else if (closed) publish();
    }
    return closed;
  } finally {
    pendingSuspensions.delete(tab);
  }
}

function removeTab(workspace, id) {
  const index = workspace.tabs.findIndex(tab => tab.id === id);
  workspace.tabs.splice(index, 1);
  if (!workspace.tabs.length) workspace.tabs.push(newTab());
  if (workspace.active === id) workspace.active = workspace.tabs[Math.max(0, index - 1)].id;
}

async function retireWorkspace(workspace, deleting) {
  const { id } = workspace;
  let pendingDeletion = workspace.deleting;
  workspaceChanges.add(id);
  try {
    if (deleting) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: 'Delete workspace ' + workspace.name + '?',
        detail: 'This removes its tabs, Speed Dial, settings, library, permissions, sign-in sessions and other site data. Downloaded files stay on disk.',
        buttons: ['Cancel', 'Delete'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1 || win.isDestroyed() || !state.workspaces.includes(workspace)
          || !canRun(state, 'deleteWorkspace', id)) return false;
    }

    if (services.busy(id)) {
      dialog.showErrorBox('Download in progress', 'Wait for downloads to finish or cancel them in this workspace first.');
      return false;
    }
    const updated = { ...workspace, archived: true, deleting };
    const workspaces = state.workspaces.map(candidate => candidate === workspace ? updated : candidate);
    const active = state.active === id ? workspaces.find(usableWorkspace).id : state.active;
    // Record pending deletion before touching Chromium data.
    save({ ...state, active, workspaces });
    pendingDeletion = deleting;
    Object.assign(workspace, updated);
    state.active = active;

    for (const tab of workspace.tabs) {
      releaseTabView(tab.id);
      if (previousURLs.has(tab)) {
        tab.url = previousURLs.get(tab);
        tab.title = tabTitle(tab.url);
        previousURLs.delete(tab);
      }
      resetTab(tab);
    }
    show();
    // Include detached tabs, descendants and any child delivered while closing its opener.
    while (workspaceContents.has(id)) {
      const closed = await Promise.allSettled([...workspaceContents.get(id)].map(closeContents));
      if (closed.some(result => result.status === 'rejected')) return false;
    }
    if (!deleting) return true;

    const partition = workspaceSession(workspace);
    await partition.clearData();
    await partition.clearAuthCache();
    await partition.closeAllConnections();
    if (!state.workspaces.includes(workspace) || !workspace.deleting) return false;
    filters.get(id).remove();
    const next = { ...state, workspaces: state.workspaces.filter(candidate => candidate !== workspace) };
    save(next);
    state = next;
    workspaceSessions.delete(id);
    filters.delete(id);
    services.forget(id);
    publish(false);
    return true;
  } catch {
    if (deleting && !pendingDeletion) throw new Error('Unable to delete workspace.');
    return false;
  } finally {
    workspaceChanges.delete(id);
  }
}

function openTabMenu(workspace, id) {
  const index = workspace.tabs.findIndex(tab => tab.id === id);
  const pinned = workspace.tabs[index].pinned;
  function item(label, name, offset) {
    const arg = offset ? { id, toIndex: index + offset } : id;
    return {
      label,
      enabled: canRun(state, name, arg),
      click() {
        if (win.isDestroyed() || currentWorkspace() !== workspace) return;
        const current = workspace.tabs.findIndex(tab => tab.id === id);
        if (current === -1) return;
        perform(name, offset ? { id, toIndex: current + offset } : id);
      },
    };
  }
  const destinations = state.workspaces.filter(target => target !== workspace && usableWorkspace(target));
  const submenu = destinations.map(target => ({
    label: target.name,
    enabled: canRun(state, 'moveToWorkspace', { id, workspaceId: target.id }),
    click() {
      if (win.isDestroyed() || currentWorkspace() !== workspace) return;
      perform('moveToWorkspace', { id, workspaceId: target.id });
    },
  }));
  Menu.buildFromTemplate([
    item(pinned ? 'Unpin tab' : 'Pin tab', 'pin'),
    item('Duplicate tab', 'duplicate'),
    item('Move left', 'move', -1),
    item('Move right', 'move', 1),
    { label: 'Move to workspace', enabled: submenu.length > 0, submenu },
    { type: 'separator' },
    item('Close tab', 'close'),
  ]).popup({ window: win });
}

function command(event, name, arg) {
  // The shell requests its initial state before did-finish-load.
  const frame = trustedShellFrame();
  if (!frame || event.sender !== win.webContents || event.senderFrame !== frame) {
    throw new Error('Unauthorized');
  }
  return perform(name, arg);
}

function commitWorkspace(workspace, updated) {
  const workspaces = state.workspaces.map(candidate => candidate === workspace ? updated : candidate);
  if (!trySave({ ...state, workspaces })) return false;
  Object.assign(workspace, updated);
  if (updated.label === undefined) delete workspace.label;
  return true;
}

function changeTab(workspace, name, arg) {
  const next = { ...workspace, tabs: [...workspace.tabs] };
  const tabs = next.tabs;
  const index = tabs.findIndex(tab => tab.id === arg);
  const source = tabs[index];
  switch (name) {
    case 'tab':
    case 'duplicate': {
      const tab = newTab();
      if (source) {
        Object.assign(tab, { url: source.url, title: source.title });
        if (source.favicon && !source.error) {
          tab.favicon = source.favicon;
          tab.iconRevision = source.iconRevision;
        }
        if (previousURLs.has(source)) previousURLs.set(tab, previousURLs.get(source));
        tabs.splice(Math.max(index + 1, pinnedCount(workspace)), 0, tab);
      } else tabs.push(tab);
      next.active = tab.id;
      break;
    }
    case 'select':
      next.active = arg;
      break;
    case 'close':
      removeTab(next, arg);
      break;
    case 'pin': {
      tabs.splice(index, 1);
      const staged = { ...source, pinned: !source.pinned };
      if (previousURLs.has(source)) previousURLs.set(staged, previousURLs.get(source));
      tabs.splice(pinnedCount(next), 0, staged);
      break;
    }
    case 'move': {
      const [tab] = tabs.splice(tabs.findIndex(candidate => candidate.id === arg.id), 1);
      tabs.splice(arg.toIndex, 0, tab);
      break;
    }
  }
  if (!commitWorkspace(workspace, normalize(next))) return false;
  if (name === 'pin') {
    // Keep the tab object captured by its live navigation handlers.
    if (source.pinned) delete source.pinned;
    else source.pinned = true;
    tabs[tabs.findIndex(tab => tab.id === arg)] = source;
  }
  if (name === 'close') closeTabView(arg);
  show();
  return true;
}

function committedPage(workspace) {
  const tab = activeTab(workspace);
  const view = views.get(tab.id);
  if (tab.error || tab.loading || !view?.getVisible() || tab.url === 'about:blank') return;
  const page = view.webContents;
  if (!page.isDestroyed() && page.getURL() === tab.url && !page.isLoadingMainFrame()) return page;
}

function libraryAction(workspace, name, arg) {
  const { library } = store;
  const { id, section, offset } = arg;
  const owner = workspace.id;
  const page = committedPage(workspace);
  const url = page && reopenURL(page.getURL());
  const origin = url && permissionOrigin(url);
  switch (name) {
    case 'library': {
      if (section === 'downloads') services.flushDownloads(owner);
      const rows = library.list(owner, section, offset, 31, arg.filter);
      const more = rows.length > 30;
      if (more) rows.pop();
      return {
        rows: section === 'downloads' ? rows.map(row => services.progress(owner, row)) : rows,
        more, tabId: workspace.active, url, origin,
      };
    }
    case 'saveBookmark':
      if (url !== arg.url) return false;
      return Boolean(library.bookmark(owner, url, arg.folder.trim()));
    case 'openEntry': {
      const row = library.lookup(owner, section, id);
      const target = row && reopenURL(row.url);
      if (!target || target === 'about:blank') return false;
      const tab = { ...newTab(), url: target, title: tabTitle(target) };
      if (!commitWorkspace(workspace, { ...workspace, tabs: [...workspace.tabs, tab], active: tab.id })) return false;
      show();
      return true;
    }
    case 'clearHistory':
      library.clearHistory(owner);
      return true;
    case 'removeEntry':
      return library.remove(owner, section, id);
    case 'cancelDownload':
      return services.cancel(owner, id);
    case 'setPermission':
      if (!origin || origin !== arg.origin || page.mainFrame.origin !== origin) return false;
      return Boolean(library.setPermission(owner, origin, arg.permission, arg.decision));
  }
}

function launchPrivate() {
  if (hidden() || win.isDestroyed()) return false;
  openPrivate({
    BrowserWindow, WebContentsView, session, dialog, Menu, securePreferences, hidden,
    searchEngine: state.searchEngine, appearance: state.appearance,
    overlay: process.platform === 'win32' ? titleBarOverlay(state.appearance.theme) : undefined,
    installFilter: partition => {
      const shield = createFilter();
      shield.install(partition);
      return shield;
    },
    onDownloadActivity(window, active) {
      if (active) privateTransfers.add(window);
      else privateTransfers.delete(window);
    },
  });
  return true;
}

function downloadsActive() {
  return privateTransfers.size > 0 || state.workspaces.some(workspace => services.busy(workspace.id));
}

function privacyAction(name, arg, workspace) {
  const id = workspace.id;
  if (!managing || hidden() || workspaceChanges.has(id) || pendingRestart || quitAttempt?.profile) return false;
  const tab = activeTab(workspace);
  const page = views.get(tab.id)?.webContents;
  const site = !tab.error && !tab.loading && page && !page.isDestroyed() && page.getURL() === tab.url
    && /^https?:/.test(tab.url) ? new URL(tab.url).origin : null;
  const filter = filters.get(id);
  switch (name) {
    case 'privateWindow': return launchPrivate();
    case 'shieldMode': filter.mode(arg.mode); break;
    case 'shieldUpdates': filter.auto(arg.updates); break;
    case 'blocking': filter.enable(arg.enabled); break;
    case 'allowSite':
      if (!site || site !== arg.site) return false;
      filter.allow(site, arg.allow);
      break;
    case 'profileAdd': profiles.add(arg.name); break;
    case 'profileSwitch': {
      const target = profiles.list().find(p => p.id === arg.id);
      if (!target || target.id === profiles.current || downloadsActive()) return false;
      if (dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Cancel', 'Restart'],
        defaultId: 0, cancelId: 0, message: 'Restart OMNID in ' + target.name + '?',
        detail: 'Save your work first. This closes all windows, including private sessions.' }) !== 1) return false;
      if (downloadsActive()) return false;
      const restart = { profile: target.id, started: false };
      pendingRestart = restart;
      setImmediate(() => {
        if (pendingRestart !== restart) return;
        if (!downloadsActive()) {
          restart.started = true;
          app.quit();
        }
        if (pendingRestart === restart) pendingRestart = undefined;
      });
      return true;
    }
    case 'cleanPreview': {
      cleanup = undefined;
      services.flushDownloads(id);
      const now = Date.now();
      const since = arg.range === 'all' ? 0 : now - (arg.range === 'hour' ? 3600000 : 86400000);
      const plan = store.library.previewCleanup(id, arg.categories, since, now);
      cleanup = { id, token: randomUUID(), plan };
      return { counts: plan.counts, token: cleanup.token };
    }
    case 'cleanApply': {
      if (!cleanup || cleanup.id !== id || cleanup.token !== arg.token) return false;
      const { plan } = cleanup;
      cleanup = undefined;
      plan.apply();
      return true;
    }
  }
  if (name === 'shieldMode' || name === 'blocking' || name === 'allowSite') publish(false);
  return { ...filter.status(site), profiles: profiles.list(), current: profiles.current };
}

function applyAppearance() {
  state.appearance = store.appearance;
  if (process.platform === 'win32' && typeof win.setTitleBarOverlay === 'function') {
    try {
      win.setTitleBarOverlay(titleBarOverlay(state.appearance.theme));
    } catch {
      console.error('OMNID could not update the title bar appearance.');
    }
  }
  publish();
}

function perform(name, arg) {
  if (name === 'split') return splitCommand(currentWorkspace(), arg);
  if (name === 'wallpaper') {
    const owner = currentWorkspace();
    if (arg !== owner.id || workspaceChanges.has(owner.id)) return false;
    try { return store.wallpaper(owner.id); } catch { return false; }
  }
  if (name === 'personalize') {
    const owner = currentWorkspace();
    if (!managing || hidden() || workspaceChanges.has(owner.id) || !arg ||
        !['appearance,value,workspaceId', 'appearance,value,wallpaper,workspaceId'].includes(Object.keys(arg).sort().join(',')) ||
        arg.workspaceId !== owner.id || !canRun(state, 'setAppearance', arg.appearance)) return false;
    const value = parsePersonalization(arg.value);
    if (!value) return false;
    try {
      store.savePersonalization(owner.id, value, arg.appearance, arg.wallpaper);
    } catch { return false; }
    workspaceStyles.set(owner, value);
    for (const tab of owner.tabs) {
      const page = views.get(tab.id)?.webContents;
      if (page && !page.isDestroyed()) stylePage(page, owner, page.getURL());
    }
    applyAppearance();
    return value;
  }
  if (!canRun(state, name, arg)) return false;

  const workspace = currentWorkspace();
  switch (name) {
    case 'get':
      return { ...shellState(), build: updater.info() };
    case 'privacy':
    case 'shieldMode':
    case 'shieldUpdates':
    case 'blocking':
    case 'allowSite':
    case 'profileAdd':
    case 'profileSwitch':
    case 'privateWindow':
    case 'cleanPreview':
    case 'cleanApply':
      try { return privacyAction(name, arg, workspace); }
      catch { throw new Error('Privacy operation unavailable.'); }
    case 'organize': {
      const next = organize(workspace, arg);
      if (!next || workspaceChanges.has(workspace.id) || !commitWorkspace(workspace, next)) return false;
      show();
      return true;
    }
    case 'chooseUpdate':
      return managing && updater.choose(win);
    case 'resources':
      return !workspaceChanges.has(workspace.id) && workspaceResources(workspace);
    case 'suspendTab':
      return suspendTab(workspace, arg);
    case 'library':
    case 'saveBookmark':
    case 'openEntry':
    case 'removeEntry':
    case 'clearHistory':
    case 'cancelDownload':
    case 'setPermission':
      if (workspaceChanges.has(workspace.id)) return false;
      try {
        return libraryAction(workspace, name, arg);
      } catch {
        throw new Error('Unable to access this workspace library.');
      }
    case 'manage':
      cleanup = undefined;
      if (arg) providerFocus = undefined;
      managing = arg;
      show();
      return true;
    case 'workspace':
    case 'create': {
      const created = name === 'create' ? newWorkspace(arg.trim(), state.workspaces.length) : null;
      const next = created
        ? { ...state, active: created.id, workspaces: [...state.workspaces, created] }
        : { ...state, active: arg };
      if (!trySave(next)) return false;
      state = next;
      show();
      return true;
    }
    case 'updateWorkspace': {
      const target = state.workspaces.find(candidate => candidate.id === arg.id);
      if (workspaceChanges.has(target.id)) return false;
      if (!commitWorkspace(target, {
        ...target, name: arg.name.trim(), color: arg.color, label: arg.label?.trim() || undefined,
      })) return false;
      for (const contents of workspaceContents.get(target.id) ?? []) popupTitles.get(contents)?.();
      publish(false);
      return true;
    }
    case 'archiveWorkspace':
    case 'deleteWorkspace': {
      if (workspaceChanges.has(arg)) return false;
      const target = state.workspaces.find(candidate => candidate.id === arg);
      return retireWorkspace(target, name === 'deleteWorkspace');
    }
    case 'restoreWorkspace': {
      if (workspaceChanges.has(arg)) return false;
      const target = state.workspaces.find(candidate => candidate.id === arg);
      if (!commitWorkspace(target, { ...target, archived: false })) return false;
      publish(false);
      return true;
    }
    case 'dropLink':
    case 'openProvider': {
      if (name === 'dropLink' && (managing || hidden() || workspaceChanges.has(workspace.id))) return false;
      const url = name === 'dropLink' ? pageURL(arg.url) : providerURL(arg.provider);
      const tab = { ...newTab(), url, title: tabTitle(url) };
      if (name === 'dropLink') previousURLs.set(tab, 'about:blank');
      if (!commitWorkspace(workspace, { ...workspace, tabs: [...workspace.tabs, tab], active: tab.id })) return false;
      providerFocus = { tabId: tab.id, keepShellFocus: false };
      show();
      return true;
    }
    case 'tab':
    case 'select':
    case 'close':
    case 'pin':
    case 'duplicate':
    case 'move':
      return changeTab(workspace, name, arg);
    case 'moveToWorkspace': {
      const source = workspace.tabs.find(tab => tab.id === arg.id);
      const target = state.workspaces.find(candidate => candidate.id === arg.workspaceId);
      const url = reopenURL(source.url);
      const tab = { ...newTab(), url, title: tabTitle(url) };
      // The source workspace's earlier address stays in that workspace.
      if (previousURLs.has(source)) previousURLs.set(tab, 'about:blank');
      const copy = { ...workspace, tabs: [...workspace.tabs] };
      removeTab(copy, source.id);
      const remaining = normalize(copy);
      const destination = { ...target, tabs: [...target.tabs, tab], active: tab.id };
      const workspaces = state.workspaces.map(candidate => {
        if (candidate === workspace) return remaining;
        if (candidate === target) return destination;
        return candidate;
      });
      if (!trySave({ ...state, active: target.id, workspaces })) return false;
      Object.assign(workspace, remaining);
      Object.assign(target, destination);
      state.active = target.id;
      closeTabView(source.id);
      show();
      return true;
    }
    case 'tabMenu':
      openTabMenu(workspace, arg);
      return true;
    case 'searchEngine':
      if (!trySave({ ...state, searchEngine: arg })) return false;
      state.searchEngine = arg;
      publish();
      return true;
    case 'setAppearance':
      try {
        store.saveAppearance(arg);
      } catch {
        return false;
      }
      applyAppearance();
      return true;
    case 'navigate': {
      const url = address(arg, state.searchEngine);
      if (!url) return false;
      providerFocus = undefined;
      const contents = activeView(workspace)?.webContents;
      if (!contents) return false;
      contents.loadURL(url).catch(() => {});
      if (!managing) contents.focus();
      return true;
    }
    case 'back':
    case 'forward': {
      const history = activeView(workspace)?.webContents.navigationHistory;
      if (!history) return false;
      if (name === 'back' && history.canGoBack()) history.goBack();
      if (name === 'forward' && history.canGoForward()) history.goForward();
      return true;
    }
    case 'reload': {
      providerFocus = undefined;
      const tab = activeTab(workspace);
      const contents = activeView(workspace)?.webContents;
      if (!contents) return false;
      if (tab.error) contents.loadURL(tab.url).catch(() => {});
      else contents.reload();
      return true;
    }
    case 'stop': {
      const tab = activeTab(workspace);
      const contents = activeView(workspace)?.webContents;
      if (!contents) return false;
      if (tab.loading) {
        if (providerFocus?.tabId === tab.id) providerFocus = undefined;
        tab.loading = false;
        contents.stop();
        publish(false);
      }
      return true;
    }
  }
  return false;
}

function windowBounds(saved) {
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(n =>
    Number.isSafeInteger(n) && Math.abs(n) < 100000)) return { width: 1280, height: 820 };
  const area = screen.getDisplayMatching(saved).workArea;
  const width = Math.max(640, Math.min(saved.width, area.width));
  const height = Math.max(420, Math.min(saved.height, area.height));
  return {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    width, height,
  };
}

function trackWindow() {
  let pending;
  let last = store.windowState;
  function record() {
    clearTimeout(pending);
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    const bounds = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    // Conversions to and from Windows display pixels can round up by one or two DIPs.
    // Don't accumulate that difference every time the browser reopens.
    if (last && ['x', 'y', 'width', 'height'].every(key => Math.abs(bounds[key] - last[key]) <= 2)) {
      if (bounds.maximized === last.maximized) {
        pendingWindowBounds = undefined;
        return;
      }
      const maximized = bounds.maximized;
      Object.assign(bounds, last, { maximized });
    }
    if (trySaveWindow(bounds)) last = bounds;
  }
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'leave-full-screen']) {
    win.on(event, () => {
      clearTimeout(pending);
      pending = setTimeout(record, 200);
    });
  }
  win.on('close', record);
  win.on('closed', () => clearTimeout(pending));
}

async function start() {
  const root = app.getPath('userData');
  profiles = openProfiles(root);
  if (profiles.directory !== root) {
    app.setPath('userData', profiles.directory);
    app.setPath('sessionData', profiles.directory);
  }
  await app.whenReady();
  store = openStore(app.getPath('userData'), freshState, pathStorage);
  state = { ...store.state, appearance: store.appearance };
  iconCache = createIconCache(app.getPath('userData'), pathStorage, () => state);
  services = createServices({
    library: store.library,
    currentPage: workspace => {
      if (hidden() || managing || win.isDestroyed() || currentWorkspace() !== workspace || !visible?.getVisible()) return;
      return visible.webContents;
    },
    owns: (workspace, contents) => !win.isDestroyed() && !contents.isDestroyed()
      && !workspaceChanges.has(workspace.id) && !closingContents.has(contents)
      && workspaceContents.get(workspace.id)?.has(contents),
    chooseFile: (workspace, name, origin) => dialog.showSaveDialogSync(win, {
      title: 'Save from ' + origin + ' · ' + workspace.name, defaultPath: path.join(app.getPath('downloads'), name),
    }),
    changed: id => {
      if (state.active === id) sendToShell('downloads-changed');
    },
    failed: () => { if (!win.isDestroyed()) reportWriteFailure(); },
  });
  app.once('will-quit', () => {
    const saved = !unsaved || trySave(state);
    iconCache?.flush();
    const windowSaved = !pendingWindowBounds || trySaveWindow(pendingWindowBounds);
    let downloadsSaved = false;
    try {
      services.flushDownloads();
      downloadsSaved = true;
    } catch {
      console.error('OMNID could not save final download status.');
    }
    let clean = Boolean(readyShellFrame) && saved && windowSaved && downloadsSaved;
    try {
      store.close(clean);
    } catch {
      clean = false;
      console.error('OMNID could not finish saving the session.');
    }
    if (quitAttempt?.profile && clean) {
      try {
        profiles.select(quitAttempt.profile);
        app.relaunch();
      } catch {
        dialog.showErrorBox('Profile switch failed', 'Open OMNID again to check the current profile.');
      }
    } else updater.onQuit(clean);
  });
  for (const workspace of state.workspaces) {
    for (const tab of workspace.tabs) {
      resetTab(tab);
      restoredTabs.add(tab);
    }
  }
  const selected = activeTab(currentWorkspace());
  if (store.unclean && selected.url !== 'about:blank') selected.error = 'interrupted';
  const windows = process.platform === 'win32';
  if (windows) Menu.setApplicationMenu(null);
  const bounds = windowBounds(store.windowState);
  const shellSession = session.defaultSession;
  shellSession.setPermissionCheckHandler(() => false);
  shellSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  shellSession.setDevicePermissionHandler(() => false);
  shellSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  shellSession.on('will-download', deny);
  const panic = installPanic({ app, BrowserWindow, webContents: require('electron').webContents,
    securePreferences, recording: page => services.hasMediaAccess(page) || page.isBeingCaptured(),
    openPrivate: launchPrivate, quitting: () => Boolean(quitAttempt) });
  hidden = panic.hidden;
  for (const event of ['on-ac', 'on-battery']) powerMonitor?.on(event, () => publish());
  function observeQuitVeto(event, preventedMeansVeto) {
    const attempt = quitAttempt;
    if (!attempt) return;
    // Read the event after synchronous listeners have had a chance to prevent it.
    queueMicrotask(() => {
      if (quitAttempt !== attempt || Boolean(event.defaultPrevented) !== preventedMeansVeto) return;
      quitAttempt = undefined;
      panic.restoreAfterCancelledQuit();
    });
  }
  app.on('before-quit', event => {
    quitAttempt = { profile: pendingRestart?.started ? pendingRestart.profile : undefined };
    pendingRestart = undefined;
    observeQuitVeto(event, true);
  });
  app.on('browser-window-created', (_, window) => {
    window.on('close', event => observeQuitVeto(event, true));
    // Preventing this event allows the window to close despite beforeunload.
    window.webContents.on('will-prevent-unload', event => observeQuitVeto(event, false));
  });
  win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#101014',
    ...(windows && {
      icon: path.join(__dirname, 'brand', 'omnid-mark.png'),
      titleBarStyle: 'hidden',
      titleBarOverlay: titleBarOverlay(state.appearance.theme),
      autoHideMenuBar: true,
    }),
    webPreferences: { ...securePreferences, session: shellSession, preload: path.join(__dirname, 'preload.cjs') },
  });
  // Windows' initial frame can include extra title-bar insets at fractional display scaling.
  if (store.windowState) win.setBounds(bounds);
  if (store.windowState?.maximized === true) win.maximize();
  trackWindow();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    win.webContents.on(event, deny);
  }
  win.webContents.on('did-navigate', () => { readyShellFrame = undefined; });
  win.webContents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') keepProviderShellFocus();
  });
  bindEditing(win.webContents, win, Menu, hidden);
  bindShortcuts(win.webContents);
  ipcMain.handle('command', command);
  let recoveredShell = false;
  win.webContents.on('render-process-gone', (_event, details) => {
    if (win.isDestroyed() || details.reason === 'clean-exit') return;
    readyShellFrame = undefined;
    managing = false;
    cleanup = undefined;
    providerFocus = undefined;
    attach(undefined);
    if (recoveredShell) {
      dialog.showErrorBox('OMNID stopped responding', 'Reopen OMNID to recover the last saved tabs.');
      app.quit();
      return;
    }
    recoveredShell = true;
    win.loadFile(chromeFile);
  });
  win.webContents.on('did-finish-load', () => {
    readyShellFrame = trustedShellFrame();
    if (readyShellFrame) show();
  });
  win.loadFile(chromeFile);
  win.on('blur', () => { providerFocus = undefined; });
  win.on('resize', layout);
  win.on('closed', () => {
    for (const owned of workspaceContents.values()) {
      for (const contents of owned) closeContents(contents).catch(() => {});
    }
  });
}

if (!app.hasSingleInstanceLock() && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start().catch(() => {
    dialog.showErrorBox('OMNID couldn’t open your workspace data',
      'Close other instances and check disk space and profile access. If the problem continues, ' +
      'repair the metadata before reopening. Keep workspaces.sqlite, its companion files and any ' +
      'legacy workspaces.json private.\n\n' + app.getPath('userData'));
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
}
