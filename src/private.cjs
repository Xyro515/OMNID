const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { address, pageURL } = require('./core.cjs');

const chromeFile = path.join(__dirname, 'private.html');
const chromeURL = pathToFileURL(chromeFile).href;
const title = 'OMNID | Private Browsing';
const chromeHeight = 112;
const blank = 'about:blank';

function deny(event) {
  event.preventDefault();
}

function denyPermissions(partition) {
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  partition.setDevicePermissionHandler(() => false);
  partition.setDisplayMediaRequestHandler((_request, callback) => callback({}));
}

function downloadName(filename) {
  const name = path.win32.basename(filename).replace(/[<>:"|?*\p{Cc}\p{Bidi_Control}]/gu, '_')
    .replace(/[ .]+$/, '').trimStart();
  return !name || /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])(?:\.|$)/i.test(name) ? 'download' : name;
}

function openPrivate({
  BrowserWindow, WebContentsView, session, dialog, securePreferences, searchEngine, installFilter,
  hidden = () => false, onDownloadActivity = () => {},
}) {
  const key = `private-${randomUUID()}`;
  const partition = session.fromPartition(key, { cache: false });
  const shellSession = session.fromPartition(`${key}-chrome`, { cache: false });
  denyPermissions(partition);
  denyPermissions(shellSession);
  shellSession.on('will-download', deny);
  installFilter(partition);

  const win = new BrowserWindow({
    title, width: 1000, height: 720, minWidth: 640, minHeight: 420,
    autoHideMenuBar: true, backgroundColor: '#171120',
    webPreferences: {
      ...securePreferences, session: shellSession, preload: path.join(__dirname, 'private-preload.cjs'),
    },
  });
  const view = new WebContentsView({ webPreferences: { ...securePreferences, session: partition } });
  const shell = win.webContents;
  const page = view.webContents;
  const popups = new Map();
  const downloads = new Set();
  let failedURL;

  function owns(contents) {
    return !win.isDestroyed() && Boolean(contents) && !contents.isDestroyed()
      && contents.session === partition && (contents === page || popups.has(contents));
  }

  function trustedFrame() {
    if (win.isDestroyed() || shell.isDestroyed() || shell.isCrashed()) return;
    const frame = shell.mainFrame;
    if (frame && !frame.isDestroyed() && !frame.detached && frame.url === chromeURL) return frame;
  }

  function state() {
    const url = failedURL || pageURL(page.getURL()) || blank;
    return {
      url: url === blank ? '' : url,
      back: page.navigationHistory.canGoBack(),
      forward: page.navigationHistory.canGoForward(),
      failed: Boolean(failedURL),
    };
  }

  function publish() {
    if (!owns(page)) return;
    const snapshot = state();
    view.setVisible(Boolean(snapshot.url));
    trustedFrame()?.send('private:state', snapshot);
  }

  function bindAddressShortcut(contents) {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt || input.shift || input.meta
          || input.isComposing || input.key.toLowerCase() !== 'l') return;
      const frame = trustedFrame();
      if (!frame) return;
      event.preventDefault();
      win.focus();
      shell.focus();
      frame.send('private:focus-address');
    });
  }

  function protect(contents) {
    function guard(event, url) {
      if (!owns(contents) || !pageURL(event.url ?? url)) deny(event);
    }
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-attach-webview', deny);
    contents.setWindowOpenHandler(({ url }) => {
      if (hidden() || !owns(contents) || !pageURL(url)) return { action: 'deny' };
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
      showOrigin(remote.getURL());
    });
    bindAddressShortcut(contents);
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
  protect(page);
  shell.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    shell.on(event, deny);
  }
  bindAddressShortcut(shell);

  function navigate(url) {
    failedURL = undefined;
    page.loadURL(url).catch(() => {}); // Navigation failure is handled by did-fail-load.
    if (url !== blank) {
      view.setVisible(true);
      page.focus();
    }
  }

  shell.ipc.handle('private:command', (event, command, value) => {
    const frame = trustedFrame();
    if (!frame || event.senderFrame !== frame || event.sender !== shell || !owns(page)) return false;
    const history = page.navigationHistory;
    switch (command) {
      case 'get':
        return state();
      case 'navigate': {
        const url = address(value, searchEngine);
        if (!url) return false;
        navigate(url);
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
        if (failedURL) navigate(failedURL);
        else if (page.getURL() && page.getURL() !== blank) page.reload();
        return true;
      default:
        return false;
    }
  });
  function commit() {
    failedURL = undefined;
    publish();
  }
  page.on('did-navigate', commit);
  page.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) commit();
  });
  page.on('did-fail-load', (_event, code, _error, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // A canceled navigation may be replaced by a newer one.
    failedURL = pageURL(url) || undefined;
    publish();
  });
  page.on('render-process-gone', () => {
    failedURL = pageURL(page.getURL()) || undefined;
    publish();
  });

  function layout() {
    const [width, height] = win.getContentSize();
    view.setBounds({ x: 0, y: chromeHeight, width, height: Math.max(0, height - chromeHeight) });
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
    if (page.isDestroyed()) void discard();
    else {
      page.once('destroyed', discard);
      page.close({ waitForBeforeUnload: false });
    }
    shellSession.clearData().catch(() => {});
  });
  win.contentView.addChildView(view);
  view.setVisible(false);
  layout();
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
