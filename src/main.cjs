const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, safeStorage, screen, session } = require('electron');
const { openStore } = require('./storage.cjs');
const { createServices } = require('./services.cjs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { address, canRun, newTab, newWorkspace, pageURL, pinnedCount, providerURL, reopenURL,
  permissionOrigin, usableWorkspace } = require('./core.cjs');

const chromeFile = path.join(__dirname, 'index.html');
const chromeURL = pathToFileURL(chromeFile).href;
const pathStorage = process.platform === 'win32' ? safeStorage : undefined;
const securePreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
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
let shellReady = false;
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

function publish(persist = false) {
  if (persist) trySave(state);
  if (shellReady && !win.isDestroyed()) win.webContents.send('state', state);
}

function currentWorkspace() {
  return state.workspaces.find(workspace => workspace.id === state.active);
}

function workspaceSession(workspace) {
  if (!workspaceSessions.has(workspace.id)) {
    const partition = session.fromPartition('persist:workspace-' + workspace.id);
    services.install(partition, workspace);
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
  win.webContents.send('focus-address');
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
    if (ctrl && key === 'tab') {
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
        win.webContents.send('library-open', { h: 'history', j: 'downloads', d: 'save', o: 'bookmarks' }[key]);
      };
    } else if (ctrl && !input.shift && key === ',') {
      action = () => {
        win.webContents.focus();
        win.webContents.send('settings-open');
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

function protect(contents, workspace, partition) {
  trackContents(workspace, contents);
  function ownsPage() {
    return usableWorkspace(workspace) && !contents.isDestroyed() && !closingContents.has(contents);
  }
  function guard(event, url) {
    if (!ownsPage() || !pageURL(event.url ?? url?.url ?? url)) event.preventDefault();
  }
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(({ url }) => {
    if (!ownsPage() || !pageURL(url)) return { action: 'deny' };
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
    if (ownsPage() && page.session === partition) {
      protect(page, workspace, partition);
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

function tabView(workspace, tab) {
  if (views.has(tab.id)) return views.get(tab.id);
  const partition = workspaceSession(workspace);
  const view = new WebContentsView({ webPreferences: { ...securePreferences, session: partition } });
  const contents = view.webContents;
  views.set(tab.id, view);
  protect(contents, workspace, partition);
  bindShortcuts(contents);
  const paused = tab.error === 'interrupted' || tab.error === 'crashed';
  let replay = restoredTabs.delete(tab) && !paused ? tab.url : null;
  if (!paused) resetTab(tab);
  view.setVisible(false);
  let pendingURL;
  let lastError = null;

  function isLive() {
    return !win.isDestroyed() && usableWorkspace(workspace) && views.get(tab.id) === view;
  }

  function commit(url, sameDocument = false) {
    if (!isLive() || !url || tab.error) return;
    const visit = url !== 'about:blank' && url !== replay
      && (!sameDocument || reopenURL(url) !== reopenURL(tab.url));
    replay = null;
    const persist = previousURLs.delete(tab) || tab.url !== url || lastError !== null;
    tab.url = url;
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
    if (!isLive() || !details.isMainFrame || details.isSameDocument) return;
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
  if (!paused) contents.loadURL(tab.url).catch(() => {});
  return view;
}

function tabTitle(url, title) {
  return url === 'about:blank' ? 'New tab' : title || new URL(url).host;
}

function updateHistory(tab, contents) {
  tab.canGoBack = contents.navigationHistory.canGoBack();
  tab.canGoForward = contents.navigationHistory.canGoForward();
}

function layout() {
  if (!visible) return;
  const [width, height] = win.getContentSize();
  visible.setBounds({ x: 68, y: 98, width: Math.max(0, width - 68), height: Math.max(0, height - 98) });
}

function activeTab(workspace) {
  return workspace.tabs.find(tab => tab.id === workspace.active);
}

function activeView(workspace) {
  return tabView(workspace, activeTab(workspace));
}

function attach(view) {
  if (visible !== view) {
    if (visible) win.contentView.removeChildView(visible);
    if (view) win.contentView.addChildView(view);
    visible = view;
  }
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
  attach(managing ? undefined : tabView(workspace, tab));
  layout();
  focusProviderTab(tab);
  publish();
}

function releaseTabView(id) {
  if (providerFocus?.tabId === id) providerFocus = undefined;
  const view = views.get(id);
  views.delete(id);
  if (view && visible === view) attach(undefined);
  return view;
}

function closeTabView(id) {
  const view = releaseTabView(id);
  if (view) closeContents(view.webContents).catch(() => {});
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
        detail: 'This removes its tabs, library, permissions, sign-in sessions and other site data. Downloaded files stay on disk.',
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
    const next = { ...state, workspaces: state.workspaces.filter(candidate => candidate !== workspace) };
    save(next);
    state = next;
    workspaceSessions.delete(id);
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
  if (event.sender !== win.webContents || !event.senderFrame
      || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== chromeURL) {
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
  if (!commitWorkspace(workspace, next)) return false;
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

function perform(name, arg) {
  if (!canRun(state, name, arg)) return false;

  const workspace = currentWorkspace();
  switch (name) {
    case 'get':
      return state;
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
    case 'openProvider': {
      const url = providerURL(arg.provider);
      const tab = { ...newTab(), url, title: tabTitle(url) };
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
      const remaining = { ...workspace, tabs: [...workspace.tabs] };
      removeTab(remaining, source.id);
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
      state.appearance = store.appearance;
      if (process.platform === 'win32' && typeof win.setTitleBarOverlay === 'function') {
        try {
          win.setTitleBarOverlay(titleBarOverlay(state.appearance.theme));
        } catch {
          console.error('OMNID could not update the title bar appearance.');
        }
      }
      publish();
      return true;
    case 'navigate': {
      const url = address(arg, state.searchEngine);
      if (!url) return false;
      providerFocus = undefined;
      const contents = activeView(workspace).webContents;
      contents.loadURL(url).catch(() => {});
      if (!managing) contents.focus();
      return true;
    }
    case 'back':
    case 'forward': {
      const history = activeView(workspace).webContents.navigationHistory;
      if (name === 'back' && history.canGoBack()) history.goBack();
      if (name === 'forward' && history.canGoForward()) history.goForward();
      return true;
    }
    case 'reload': {
      providerFocus = undefined;
      const tab = activeTab(workspace);
      const contents = activeView(workspace).webContents;
      if (tab.error) contents.loadURL(tab.url).catch(() => {});
      else contents.reload();
      return true;
    }
    case 'stop': {
      const tab = activeTab(workspace);
      const contents = activeView(workspace).webContents;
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
  await app.whenReady();
  store = openStore(app.getPath('userData'), freshState, pathStorage);
  state = { ...store.state, appearance: store.appearance };
  services = createServices({
    library: store.library,
    currentPage: workspace => {
      if (managing || win.isDestroyed() || currentWorkspace() !== workspace || !visible?.getVisible()) return;
      return visible.webContents;
    },
    owns: (workspace, contents) => !win.isDestroyed() && !contents.isDestroyed()
      && !workspaceChanges.has(workspace.id) && !closingContents.has(contents)
      && workspaceContents.get(workspace.id)?.has(contents),
    chooseFile: (workspace, name, origin) => dialog.showSaveDialogSync(win, {
      title: 'Save from ' + origin + ' · ' + workspace.name, defaultPath: path.join(app.getPath('downloads'), name),
    }),
    changed: id => {
      if (shellReady && !win.isDestroyed() && state.active === id) win.webContents.send('downloads-changed');
    },
    failed: () => { if (!win.isDestroyed()) reportWriteFailure(); },
  });
  app.once('will-quit', () => {
    const saved = !unsaved || trySave(state);
    const windowSaved = !pendingWindowBounds || trySaveWindow(pendingWindowBounds);
    let downloadsSaved = false;
    try {
      services.flushDownloads();
      downloadsSaved = true;
    } catch {
      console.error('OMNID could not save final download status.');
    }
    try {
      store.close(shellReady && saved && windowSaved && downloadsSaved);
    } catch {
      console.error('OMNID could not finish saving the session.');
    }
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
    webPreferences: { ...securePreferences, preload: path.join(__dirname, 'preload.cjs') },
  });
  // Windows' initial frame can include extra title-bar insets at fractional display scaling.
  if (store.windowState) win.setBounds(bounds);
  if (store.windowState?.maximized === true) win.maximize();
  trackWindow();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') keepProviderShellFocus();
  });
  bindShortcuts(win.webContents);
  ipcMain.handle('command', command);
  let recoveredShell = false;
  win.webContents.on('render-process-gone', (_event, details) => {
    if (win.isDestroyed() || details.reason === 'clean-exit') return;
    shellReady = false;
    managing = false;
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
    shellReady = true;
    show();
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
