const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { address, canRun, droppedURL, newTab, opensTab, pageURL } = require('./core.cjs');
const { trackIcon } = require('./favicon.cjs');
const { bindEditing, allowCopy } = require('./editing.cjs');

const chromeFile = path.join(__dirname, 'private.html');
const chromeURL = pathToFileURL(chromeFile).href;
const title = 'OMNID | Private Browsing';
const chromeWidth = 68;
const chromeHeight = 98;
const blank = 'about:blank';
const ctrlCommands = new Map([['t', 'tab'], ['w', 'close'], ['r', 'reload']]);

function deny(event) {
  event.preventDefault();
}

function denyPermissions(partition, activePage) {
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (activePage && permission === 'clipboard-sanitized-write') {
      allowCopy(contents, details, () => activePage(contents)).then(callback);
    } else callback(false);
  });
  partition.setDevicePermissionHandler(() => false);
  partition.setDisplayMediaRequestHandler((_request, callback) => callback({}));
}

function downloadName(filename) {
  const name = path.win32.basename(filename).replace(/[<>:"|?*\p{Cc}\p{Bidi_Control}]/gu, '_')
    .replace(/[ .]+$/, '').trimStart();
  return !name || /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])(?:\.|$)/i.test(name) ? 'download' : name;
}

function openPrivate({
  BrowserWindow, WebContentsView, session, dialog, Menu, securePreferences, searchEngine = 'google',
  appearance, overlay, installFilter,
  hidden = () => false, onDownloadActivity = () => {},
}) {
  const key = `private-${randomUUID()}`;
  const partition = session.fromPartition(key, { cache: false });
  const shellSession = session.fromPartition(`${key}-chrome`, { cache: false });
  denyPermissions(partition, page => !hidden() && owns(page) && active?.view.webContents === page);
  denyPermissions(shellSession);
  shellSession.on('will-download', deny);
  const shield = installFilter(partition);

  const win = new BrowserWindow({
    title, width: 1000, height: 720, minWidth: 640, minHeight: 420,
    autoHideMenuBar: true, backgroundColor: '#171120',
    titleBarStyle: 'hidden', titleBarOverlay: overlay,
    webPreferences: {
      ...securePreferences, session: shellSession, preload: path.join(__dirname, 'private-preload.cjs'),
    },
  });
  const shell = win.webContents;
  const tabs = [];
  const pages = new Set();
  const popups = new Map();
  const downloads = new Set();
  let active;

  function owns(contents) {
    return !win.isDestroyed() && Boolean(contents) && !contents.isDestroyed()
      && contents.session === partition
      && (tabs.some(({ view }) => view.webContents === contents) || popups.has(contents));
  }

  function trustedFrame() {
    if (win.isDestroyed() || shell.isDestroyed() || shell.isCrashed()) return;
    const frame = shell.mainFrame;
    if (frame && !frame.isDestroyed() && !frame.detached && frame.url === chromeURL) return frame;
  }

  function state() {
    const { tab, view } = active;
    const history = view.webContents.navigationHistory;
    return {
      url: tab.url === blank ? '' : tab.url,
      back: history.canGoBack(),
      forward: history.canGoForward(),
      failed: Boolean(tab.error),
      active: tab.id,
      tabs: tabs.map(entry => ({ favicon: undefined, iconRevision: undefined, ...entry.tab })),
      searchEngine,
      appearance,
    };
  }

  function showPage({ tab }) {
    return tab.url !== blank && !tab.error;
  }

  function publish() {
    if (!owns(active?.view.webContents)) return;
    active.view.setVisible(showPage(active));
    trustedFrame()?.send('private:state', state());
  }

  function focusAddress() {
    active.focusOnCommit = false;
    win.focus();
    shell.focus();
    trustedFrame()?.send('private:focus-address');
  }

  function bindShortcuts(contents, popup = false) {
    bindEditing(contents, popup ? popups.get(contents) : win, Menu, hidden);
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.meta || input.isComposing || !trustedFrame()) return;
      if (contents !== shell && !owns(contents)) return;
      if (!popup && contents !== shell && contents !== active.view.webContents) return;
      const key = input.key.toLowerCase();
      const ctrl = input.control && !input.alt;
      const alt = input.alt && !input.control && !input.shift;
      if (ctrl && !input.shift && key === 'l') {
        event.preventDefault();
        focusAddress();
        return;
      }
      if (popup) return;
      let command;
      let value;
      if (ctrl && key === 'tab') {
        const step = input.shift ? -1 : 1;
        command = 'select';
        value = tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length].tab.id;
      } else if (ctrl && !input.shift) {
        command = ctrlCommands.get(key);
        if (command === 'close') value = active.tab.id;
      } else if (alt) {
        if (key === 'arrowleft') command = 'back';
        if (key === 'arrowright') command = 'forward';
      }
      if (!command) return;
      event.preventDefault();
      perform(command, value);
    });
  }

  function protect(contents) {
    shield?.attach?.(contents);
    function guard(event, url) {
      if (!owns(contents) || !pageURL(event.url ?? url)) deny(event);
    }
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-attach-webview', deny);
    contents.setWindowOpenHandler(details => {
      const { url, disposition } = details;
      if (hidden() || !owns(contents) || !pageURL(url) || shield?.popup?.(contents, url)) return { action: 'deny' };
      if (opensTab(details)) {
        return {
          action: 'allow', outlivesOpener: true,
          overrideBrowserWindowOptions: { webPreferences: { ...securePreferences, session: partition } },
          createWindow(options) {
            const entry = createTab(options);
            if (disposition !== 'background-tab' && (active.view.webContents === contents || popups.has(contents))) {
              active.focusOnCommit = false;
              active.view.setVisible(false);
              active = entry;
              entry.focusOnCommit = true;
            }
            publish();
            return entry.view.webContents;
          },
        };
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title, frame: true, titleBarStyle: 'default', fullscreen: false, autoHideMenuBar: true,
          webPreferences: { ...securePreferences, session: partition },
        },
      };
    });
    contents.on('did-create-window', child => {
      const remote = child.webContents;
      if (hidden() || !owns(contents) || remote.session !== partition) {
        child.destroy();
        return;
      }
      popups.set(remote, child);
      remote.once('destroyed', () => popups.delete(remote));
      function showOrigin(url) {
        const safe = pageURL(url);
        child.setTitle(safe && safe !== blank ? `${title} | ${new URL(safe).origin}` : title);
      }
      child.on('page-title-updated', deny);
      remote.on('page-title-updated', deny);
      remote.on('did-navigate', (_event, url) => showOrigin(url));
      protect(remote);
      bindShortcuts(remote, true);
      showOrigin(remote.getURL());
    });
  }

  partition.on('will-download', (event, item, contents) => {
    if (!owns(contents)) return deny(event);
    try {
      // Electron only accepts setSavePath during will-download.
      const target = dialog.showSaveDialogSync(popups.get(contents) || win, {
        title: 'Save Private Download', defaultPath: downloadName(item.getFilename()),
        properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
      });
      if (!owns(contents) || typeof target !== 'string' || !path.isAbsolute(target)) return deny(event);
      item.setSavePath(target);
      downloads.add(item);
      item.once('done', () => {
        if (downloads.delete(item) && !downloads.size) onDownloadActivity(win, false);
      });
      if (downloads.size === 1) onDownloadActivity(win, true);
    } catch {
      deny(event);
    }
  });
  shell.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    shell.on(event, deny);
  }
  bindShortcuts(shell);

  function navigate(entry, url, focus = false) {
    const page = entry.view.webContents;
    entry.focusOnCommit = focus && url !== blank && !showPage(entry);
    if (focus && url !== blank && showPage(entry)) page.focus();
    page.loadURL(url).catch(() => {}); // Navigation failure is handled by did-fail-load.
  }

  shell.ipc.handle('private:command', (event, command, value) => {
    const frame = trustedFrame();
    if (!frame || event.senderFrame !== frame || event.sender !== shell
        || !owns(active?.view.webContents)) return false;
    return perform(command, value);
  });

  function select(entry) {
    if (active && active !== entry) {
      active.focusOnCommit = false;
      active.view.setVisible(false);
    }
    active = entry;
    publish();
    if (showPage(entry)) entry.view.webContents.focus();
    else focusAddress();
  }

  function perform(command, value) {
    const { tab, view } = active;
    const page = view.webContents;
    const history = page.navigationHistory;
    switch (command) {
      case 'get':
        return state();
      case 'shieldMenu': {
        if (!shield || hidden() || !Menu || value !== undefined) return false;
        const url = page.getURL();
        const site = /^https?:/.test(url) ? new URL(url).origin : null;
        const info = shield.status(site);
        const valid = () => !hidden() && owns(page) && active.view.webContents === page && page.getURL() === url;
        Menu.buildFromTemplate([
          { label: 'OMNID Shield - ' + info.total + ' blocked in private window', enabled: false },
          ...['standard', 'strict', 'off'].map(mode => ({
            type: 'radio', label: mode[0].toUpperCase() + mode.slice(1), checked: mode === info.mode,
            click() { if (valid()) shield.mode(mode); },
          })),
          { type: 'separator' },
          { label: 'Allow this site (' + info.count + ' blocked)', type: 'checkbox',
            enabled: !!site && info.enabled, checked: info.excepted,
            click() { if (site && valid()) shield.allow(site, !info.excepted); } },
          { label: 'Reload to apply all changes', enabled: !!site, click() { if (valid()) page.reload(); } },
        ]).popup({ window: win });
        return true;
      }
      case 'dropLink': {
        const url = droppedURL(value?.url);
        if (!url || hidden() || value.tabId !== tab.id) return false;
        select(createTab());
        navigate(active, url, true);
        return true;
      }
      case 'tab':
        select(createTab());
        return true;
      case 'select':
      case 'close':
      case 'pin': {
        const index = tabs.findIndex(entry => entry.tab.id === value);
        if (index === -1) return false;
        const entry = tabs[index];
        if (command === 'select') {
          select(entry);
        } else if (command === 'pin') {
          entry.tab.pinned = !entry.tab.pinned;
          tabs.splice(index, 1);
          const firstUnpinned = tabs.findIndex(({ tab }) => !tab.pinned);
          tabs.splice(firstUnpinned === -1 ? tabs.length : firstUnpinned, 0, entry);
          publish();
        } else if (tabs.length === 1) {
          win.close();
        } else {
          tabs.splice(index, 1);
          if (entry === active) select(tabs[Math.min(index, tabs.length - 1)]);
          else publish();
          win.contentView.removeChildView(entry.view);
          entry.view.webContents.close({ waitForBeforeUnload: false });
        }
        return true;
      }
      case 'searchEngine':
        if (!canRun(null, command, value)) return false;
        searchEngine = value;
        publish();
        return true;
      case 'navigate': {
        const url = address(value, searchEngine);
        if (!url) return false;
        navigate(active, url, true);
        return true;
      }
      case 'back':
        if (!history.canGoBack()) return false;
        history.goBack();
        return true;
      case 'forward':
        if (!history.canGoForward()) return false;
        history.goForward();
        return true;
      case 'reload':
        if (tab.error) navigate(active, tab.url);
        else if (tab.url !== blank) page.reload();
        return true;
      case 'stop':
        if (tab.loading) {
          active.focusOnCommit = false;
          tab.loading = false;
          page.stop();
          publish();
        }
        return true;
      default:
        return false;
    }
  }

  function createTab(link) {
    const tab = { ...newTab(), loading: false, error: null, pinned: false };
    const view = new WebContentsView({ ...(link?.webContents && { webContents: link.webContents }), webPreferences: { ...securePreferences, session: partition } });
    const page = view.webContents;
    const entry = { tab, view, focusOnCommit: false };
    tabs.push(entry);
    pages.add(page);
    page.once('destroyed', () => pages.delete(page));
    view.setVisible(false);
    win.contentView.addChildView(view);
    layout();
    protect(page);
    bindShortcuts(page);
    trackIcon(page, tab, () => owns(page), publish);

    function setLocation(url, pageTitle) {
      tab.url = url;
      tab.title = url === blank ? 'New tab' : pageTitle || new URL(url).host;
    }

    function commit(url) {
      const safe = pageURL(url);
      if (!safe || !owns(page)) return;
      setLocation(safe, page.getTitle());
      tab.error = null;
      publish();
      if (entry.focusOnCommit && active === entry && showPage(entry)) page.focus();
      entry.focusOnCommit = false;
    }

    let pendingURL;
    page.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
      if (!owns(page) || !isMainFrame || isSameDocument) return;
      pendingURL = pageURL(url);
      tab.loading = true;
      publish();
    });
    page.on('did-redirect-navigation', ({ url, isMainFrame }) => {
      if (owns(page) && isMainFrame && tab.loading) pendingURL = pageURL(url);
    });
    page.on('did-navigate', (_event, url) => commit(url));
    page.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame && !tab.error) commit(url);
    });
    page.on('page-title-updated', (_event, title) => {
      if (!owns(page) || tab.error || tab.url !== page.getURL()) return;
      setLocation(tab.url, title);
      publish();
    });
    page.on('did-fail-load', (_event, code, _error, url, isMainFrame) => {
      const failedURL = pageURL(url);
      if (!owns(page) || !isMainFrame || code === -3 || !tab.loading
          || !failedURL || failedURL !== pendingURL) return;
      setLocation(failedURL);
      tab.error = code <= -200 && code > -300 ? 'certificate' : 'navigation';
      tab.loading = false;
      entry.focusOnCommit = false;
      delete tab.favicon;
      delete tab.iconRevision;
      publish();
    });
    page.on('did-stop-loading', () => {
      if (!owns(page)) return;
      pendingURL = undefined;
      tab.loading = false;
      entry.focusOnCommit = false;
      publish();
    });
    page.on('render-process-gone', (_event, details) => {
      if (!owns(page) || details?.reason === 'clean-exit') return;
      if (tab.url === blank && pendingURL) setLocation(pendingURL);
      tab.error = 'crashed';
      tab.loading = false;
      pendingURL = undefined;
      entry.focusOnCommit = false;
      delete tab.favicon;
      delete tab.iconRevision;
      publish();
    });
    return entry;
  }

  function layout() {
    const [width, height] = win.getContentSize();
    for (const { view } of tabs) {
      view.setBounds({
        x: chromeWidth, y: chromeHeight,
        width: Math.max(0, width - chromeWidth), height: Math.max(0, height - chromeHeight),
      });
    }
  }

  async function discard() {
    await partition.closeAllConnections().catch(() => {});
    await partition.clearData().catch(() => {});
  }
  win.on('resize', layout);
  win.once('closed', () => {
    if (downloads.size) {
      const active = [...downloads];
      downloads.clear();
      onDownloadActivity(win, false);
      for (const item of active) item.cancel();
    }
    for (const child of popups.values()) {
      if (!child.isDestroyed()) child.destroy();
    }
    const closedPages = [...pages].map(page => new Promise(resolve => page.once('destroyed', resolve)));
    for (const { view } of tabs) {
      if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
    }
    void Promise.all(closedPages).then(discard);
    shellSession.clearData().catch(() => {});
  });
  active = createTab();
  function shellFailed() {
    if (win.isDestroyed()) return;
    win.destroy();
    dialog.showErrorBox('Private Browsing', 'The private window could not open. Try opening it again.');
  }
  shell.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') shellFailed();
  });
  win.loadFile(chromeFile).catch(shellFailed);
  return win;
}

module.exports = { openPrivate };
