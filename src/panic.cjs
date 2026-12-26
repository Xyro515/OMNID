const path = require('node:path');

// Hide complete native windows so the contents of split panes and popups stay attached.
function installPanic({ app, BrowserWindow, webContents, securePreferences, recording, openPrivate, quitting }) {
  let cover, focused;
  const windows = new Map();
  const muted = new Map();
  function silence(page) {
    if (page.isDestroyed() || muted.has(page)) return;
    muted.set(page, page.isAudioMuted());
    page.setAudioMuted(true);
  }
  function hide(win) {
    if (win === cover || win.isDestroyed()) return;
    if (!windows.has(win)) windows.set(win, { visible: win.isVisible(), minimized: win.isMinimized() });
    win.hide();
  }
  function restore() {
    for (const [page, prior] of muted) if (!page.isDestroyed()) page.setAudioMuted(prior);
    for (const [win, prior] of windows) {
      if (win.isDestroyed()) continue;
      if (prior.minimized) win.minimize();
      else if (prior.visible) win.showInactive();
    }
    windows.clear();
    muted.clear();
    if (focused && !focused.isDestroyed()) focused.focus();
    focused = undefined;
  }
  function toggle() {
    if (quitting()) return;
    if (cover) return cover.close();
    focused = BrowserWindow.getFocusedWindow();
    const pages = webContents.getAllWebContents();
    const capture = pages.some(page => !page.isDestroyed() && recording(page));
    const title = capture ? 'Camera or microphone access active • OMNID' : 'OMNID';
    cover = new BrowserWindow({ width: 480, height: 260, show: false, title,
      autoHideMenuBar: true, backgroundColor: '#101014', webPreferences: securePreferences });
    cover.on('closed', () => {
      cover = undefined;
      if (!quitting()) restore();
    });
    cover.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    cover.webContents.on('will-navigate', event => event.preventDefault());
    cover.webContents.on('page-title-updated', event => event.preventDefault());
    for (const page of pages) silence(page);
    for (const win of BrowserWindow.getAllWindows()) hide(win);
    cover.loadFile(path.join(__dirname, 'paused.html'), { hash: capture ? 'capture' : '' }).catch(() => cover?.close());
    cover.show();
  }
  app.on('browser-window-created', (_, win) => {
    win.on('show', () => { if (cover && win !== cover) hide(win); });
  });
  app.on('web-contents-created', (_, page) => {
    if (cover) silence(page);
    page.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.meta || input.alt || input.isComposing) return;
      const key = input.key.toLowerCase();
      const panic = key === 'f12' && !input.control && !input.shift;
      if (!panic && !(key === 'n' && input.control && input.shift && !cover)) return;
      event.preventDefault();
      if (!input.isAutoRepeat) {
        if (panic) toggle();
        else openPrivate();
      }
    });
  });
  return {
    hidden: () => Boolean(cover),
    restoreAfterCancelledQuit() { if (!cover) restore(); },
  };
}
module.exports = { installPanic };
