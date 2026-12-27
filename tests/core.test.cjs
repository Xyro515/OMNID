const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const { defaultAppearance } = require('../src/appearance.cjs');
const { address, canRun, newTab, newWorkspace, pageURL, restore, snapshot } = require('../src/core.cjs');
const { trackIcon } = require('../src/favicon.cjs');
const { createResourceSampler } = require('../src/resources.cjs');

for (const fullNavigation of [false, true]) {
  test(fullNavigation
    ? 'favicon decode is discarded after a full same-origin navigation'
    : 'favicon survives a fragment navigation during debounce and decode', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const tab = { url: 'https://example.test/docs/page' };
    let currentURL = tab.url;
    const pixels = new Uint8Array(4096).fill(42);
    const decode = Promise.withResolvers();
    const fetch = t.mock.fn(async () => new Response(Uint8Array.of(1)));
    const contents = Object.assign(new EventEmitter(), {
      getURL: () => currentURL,
      isDestroyed: () => false,
      session: { fetch },
      executeJavaScriptInIsolatedWorld: t.mock.fn(() => decode.promise),
    });
    const publish = t.mock.fn();
    trackIcon(contents, tab, () => true, publish);
    contents.on('did-navigate', (_event, url) => { tab.url = url; });
    contents.on('did-navigate-in-page', (_event, url) => { tab.url = url; });

    contents.emit('page-favicon-updated', {}, ['favicon.png']);
    if (!fullNavigation) {
      currentURL += '#first';
      contents.emit('did-navigate-in-page', {}, currentURL, true);
    }
    t.mock.timers.tick(80);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(fetch.mock.calls[0].arguments[0], 'https://example.test/docs/favicon.png');
    assert.equal(contents.executeJavaScriptInIsolatedWorld.mock.callCount(), 1);

    if (fullNavigation) {
      currentURL = 'https://example.test/other';
      contents.emit('did-navigate', {}, currentURL);
      assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true);
    } else {
      currentURL = 'https://example.test/docs/page#second';
      contents.emit('did-navigate-in-page', {}, currentURL, true);
    }
    decode.resolve(pixels.buffer);
    await new Promise(resolve => setImmediate(resolve));
    if (fullNavigation) {
      assert.equal(tab.favicon, undefined);
      assert.equal(tab.iconRevision, undefined);
      assert.equal(publish.mock.callCount(), 0);
    } else {
      assert.deepEqual(tab.favicon, pixels);
      assert.ok(tab.iconRevision > 0);
      assert.equal(publish.mock.callCount(), 1);
    }
  });
}

test('favicon is reacquired after same-site navigation without a second favicon event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tab = { url: 'http://127.0.0.1:3000/page' };
  const logo = 'http://127.0.0.1:3000/logo.svg';
  const pixels = new Uint8Array(4096).fill(42);
  const fetch = t.mock.fn(async () => new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }));
  const execute = t.mock.fn(async () => pixels.buffer);
  const contents = Object.assign(new EventEmitter(), {
    getURL: () => tab.url,
    isDestroyed: () => false,
    session: { fetch },
    executeJavaScriptInIsolatedWorld: execute,
  });
  const publish = t.mock.fn();
  trackIcon(contents, tab, () => true, publish);

  contents.emit('page-favicon-updated', {}, [logo]);
  contents.emit('did-finish-load');
  t.mock.timers.tick(80);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tab.favicon, pixels);
  const previousRevision = tab.iconRevision;

  tab.url = 'http://127.0.0.1:3000/updated';
  contents.emit('did-navigate', {}, tab.url);
  assert.equal(tab.favicon, undefined);
  execute.mock.mockImplementationOnce(async (world, [{ code }]) => {
    assert.equal(world, 1001);
    const document = { getElementsByTagName: () => [{ rel: 'shortcut ICON', href: logo, getAttribute: () => '/logo.svg' }] };
    return compileFunction('return ' + code, ['document'])(document);
  });
  contents.emit('did-finish-load');
  t.mock.timers.tick(80);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [logo, logo]);
  assert.deepEqual(tab.favicon, pixels);
  assert.ok(tab.iconRevision > previousRevision);
  assert.equal(publish.mock.callCount(), 2);

  contents.emit('destroyed');
  assert.deepEqual(tab.favicon, pixels);
  assert.ok(tab.iconRevision > previousRevision);
  assert.equal(publish.mock.callCount(), 2);
});

for (const protocol of ['http:', 'https:']) {
  test(`favicon falls back to the page origin after unusable icon candidates on ${protocol}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const origin = protocol + '//example.test';
    const tab = { url: origin + '/docs/page' };
    const pixels = new Uint8Array(4096).fill(42);
    const fetch = t.mock.fn(async url => url === origin + '/favicon.ico'
      ? new Response(Uint8Array.of(1))
      : new Response('', { status: 404 }));
    const contents = Object.assign(new EventEmitter(), {
      getURL: () => tab.url,
      isDestroyed: () => false,
      session: { fetch },
      executeJavaScriptInIsolatedWorld: t.mock.fn(async () => pixels.buffer),
    });
    const publish = t.mock.fn();
    trackIcon(contents, tab, () => true, publish);
    contents.executeJavaScriptInIsolatedWorld.mock.mockImplementationOnce(async () => [
      'http://example.test:8080/other.png',
      'http://example.test/declared.png',
      'data:text/html,not-an-image',
    ]);

    contents.emit('page-favicon-updated', {}, ['file:///private/favicon.png']);
    contents.emit('did-finish-load');
    t.mock.timers.tick(80);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(80);
    await new Promise(resolve => setImmediate(resolve));

    const expected = protocol === 'http:' ? ['http://example.test/declared.png'] : [];
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [...expected, origin + '/favicon.ico']);
    for (const { arguments: [, options] } of fetch.mock.calls) {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.referrerPolicy, 'no-referrer');
    }
    assert.deepEqual(tab.favicon, pixels);
    assert.equal(publish.mock.callCount(), 1);
  });
}

test('favicon accepts bounded inline image bytes without a session request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tab = { url: 'https://example.test/' };
  const pixels = new Uint8Array(4096).fill(42);
  const fetch = t.mock.fn();
  const execute = t.mock.fn(async (world, [{ code }]) => {
    assert.equal(world, 1001);
    const createImageBitmap = async blob => {
      assert.equal(blob.type, 'image/png');
      assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), Uint8Array.of(255, 1));
      return {};
    };
    const context = { drawImage() {}, getImageData: () => ({ data: pixels }) };
    const document = { createElement: () => ({ getContext: () => context }) };
    const browserBytes = { fromBase64: value => Uint8Array.from(Buffer.from(value, 'base64')) };
    return compileFunction('return ' + code, ['createImageBitmap', 'document', 'Uint8Array'])(
      createImageBitmap, document, browserBytes,
    );
  });
  const contents = Object.assign(new EventEmitter(), {
    getURL: () => tab.url,
    isDestroyed: () => false,
    session: { fetch },
    executeJavaScriptInIsolatedWorld: execute,
  });
  const publish = t.mock.fn();
  trackIcon(contents, tab, () => true, publish);

  contents.emit('page-favicon-updated', {}, [
    'data:image/png;base64,' + 'A'.repeat(32768),
    'data:image/png;base64,****',
    'data:image/png,%FF%01#ignored',
  ]);
  t.mock.timers.tick(80);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(execute.mock.callCount(), 1);
  assert.ok(tab.favicon);
  assert.deepEqual(tab.favicon, pixels);
  assert.equal(publish.mock.callCount(), 1);

  contents.emit('page-favicon-updated', {}, ['data:image/png;base64,/wE%3D']);
  t.mock.timers.tick(80);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(execute.mock.callCount(), 2);
  assert.ok(tab.favicon);
  assert.deepEqual(tab.favicon, pixels);
});

test('destroyed tab discards in-flight favicon discovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tab = { url: 'https://example.test/' };
  const discovery = Promise.withResolvers();
  const fetch = t.mock.fn();
  const execute = t.mock.fn(() => discovery.promise);
  const contents = Object.assign(new EventEmitter(), {
    getURL: () => tab.url,
    isDestroyed: () => false,
    session: { fetch },
    executeJavaScriptInIsolatedWorld: execute,
  });
  const publish = t.mock.fn();
  trackIcon(contents, tab, () => true, publish);

  contents.emit('did-finish-load');
  t.mock.timers.tick(80);
  assert.equal(execute.mock.callCount(), 1);
  contents.emit('destroyed');
  discovery.resolve(['https://example.test/late.png']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(publish.mock.callCount(), 0);
});

test('empty and unsupported addresses cause no navigation or search', () => {
  for (const input of [
    '  ', 'file:///synthetic', 'javascript:alert(1)', 'myapp://callback',
    'https://user:synthetic@example.test/', 'user:synthetic@example.test',
    'example.test:invalid',
  ]) {
    assert.equal(address(input), null, input);
  }
});

test('local endpoints navigate directly', () => {
  assert.equal(address('localhost:3000'), 'http://localhost:3000/');
  assert.equal(address('127.0.0.1:8000/path'), 'http://127.0.0.1:8000/path');
  assert.equal(address('[::1]:8000/path'), 'http://[::1]:8000/path');
});

test('ordinary hostnames and search text still work', () => {
  assert.equal(address('  example.test/path  '), 'https://example.test/path');
  assert.equal(address('example.test/path with spaces'), 'https://example.test/path%20with%20spaces');
  assert.equal(address('synthetic query'), 'https://www.google.com/search?q=synthetic%20query');
});

test('web contents may open only HTTP(S) and the exact blank page', () => {
  for (const input of ['file:///synthetic', 'data:text/html,synthetic', 'about:blank#fragment', 'https:example.test']) {
    assert.equal(pageURL(input), null, input);
  }
  assert.equal(pageURL('https://user:synthetic@example.test'), null);
  assert.equal(pageURL('https://example.test/callback?code=synthetic#step'),
    'https://example.test/callback?code=synthetic#step');
  assert.equal(pageURL('about:blank'), 'about:blank');
});

function exampleState() {
  const work = newWorkspace('Work');
  const personal = newWorkspace('Personal');
  return { active: work.id, searchEngine: 'google', workspaces: [personal, work] };
}

test('spelling replacements and autocorrect preference stay with the focused page', async () => {
  const { visible, getMenu } = await startWithState(JSON.stringify(exampleState()));
  const page = [...visible][0].webContents;
  page.focus();
  const replacements = [];
  const settings = [];
  page.replaceMisspelling = word => replacements.push(word);
  page.executeJavaScriptInIsolatedWorld = async (id, scripts) => settings.push([id, scripts[0].code.endsWith('(true)')]);
  const open = () => {
    page.emit('context-menu', {}, { isEditable: true, editFlags: {}, misspelledWord: 'tset', dictionarySuggestions: ['test'] });
    return getMenu();
  };
  const menu = open();
  const suggestion = menu.find(item => item.label === 'test');
  const toggle = menu.find(item => item.type === 'checkbox');
  assert.equal(toggle.checked, true);
  suggestion.click();
  toggle.click();
  assert.equal(open().find(item => item.type === 'checkbox').checked, false);
  page.emit('did-navigate', {}, 'https://example.test/next');
  page.emit('dom-ready');
  suggestion.click();
  toggle.click();
  assert.deepEqual(replacements, ['test']);
  assert.deepEqual(settings, [[1003, false], [1003, false]]);
});

test('clipboard shortcuts and context menu target only the original focused document', async () => {
  const { win, visible, getMenu } = await startWithState(JSON.stringify(exampleState()));
  const page = [...visible][0].webContents;
  const popup = deliverPopup(page);
  for (const contents of [win.webContents, page, popup.webContents]) {
    const events = [];
    contents.focus();
    contents.copy = () => events.push('copy');
    contents.paste = () => events.push('paste');
    contents.pasteAndMatchStyle = () => events.push('plain');
    const key = (key, extra = {}) => contents.emit('before-input-event', { preventDefault() {} },
      { type: 'keyDown', key, control: true, ...extra });
    key('c');
    key('v');
    key('V', { shift: true });
    key('v', { alt: true });
    key('c', { isComposing: true });
    assert.deepEqual(events, ['copy', 'paste', 'plain']);
    contents.emit('context-menu', {}, { isEditable: true, editFlags: { canPaste: true, canCopy: false } });
    const menu = getMenu();
    assert.equal(menu.find(entry => entry.label === 'Copy').enabled, false);
    const paste = menu.find(entry => entry.label === 'Paste');
    paste.click();
    assert.equal(events.length, 4);
    contents.emit('did-navigate', {}, 'https://example.test/next');
    paste.click();
    assert.equal(events.length, 4);
  }
});

test('new workspaces start with an offline tab and restore distinct IDs', () => {
  const state = exampleState();
  for (const workspace of state.workspaces) {
    assert.equal(workspace.tabs.length, 1);
    assert.deepEqual(workspace.tabs[0], { id: workspace.active, url: 'about:blank', title: 'New tab' });
  }
  assert.deepEqual(restore(JSON.parse(JSON.stringify(state))), state);
});

test('saved metadata defaults to origins and keeps active selections', () => {
  const state = exampleState();
  const [personal, work] = state.workspaces;
  const callback = work.tabs[0];
  callback.url = 'https://example.test/callback?code=synthetic#opaque';
  callback.title = 'Redirect ' + callback.url;
  const credentials = personal.tabs[0];
  credentials.url = 'https://user:synthetic@example.test/';
  credentials.title = 'Any page-controlled title';
  const safe = newTab();
  safe.url = 'http://localhost:3000/reports';
  work.tabs.unshift(safe);

  const saved = snapshot(state);
  const disk = JSON.stringify(saved);
  assert.equal(disk.includes('synthetic'), false);
  assert.equal(disk.includes('opaque'), false);
  assert.equal(disk.includes('Redirect'), false);
  assert.equal(saved.active, work.id);
  assert.equal(saved.workspaces[1].active, callback.id);
  assert.deepEqual(saved.workspaces[1].tabs, [
    { id: safe.id, url: 'http://localhost:3000/', title: 'localhost:3000' },
    { id: callback.id, url: 'https://example.test/', title: 'example.test' },
  ]);
  assert.deepEqual(saved.workspaces[0].tabs[0],
    { id: credentials.id, url: 'about:blank', title: 'New tab' });
  assert.equal(callback.url, 'https://example.test/callback?code=synthetic#opaque');
  assert.deepEqual(restore(state), saved);
  assert.deepEqual(restore(JSON.parse(disk)), saved);
});

test('available storage protects only ordinary paths and restores them without page secrets', () => {
  const state = exampleState();
  const workspace = state.workspaces[1];
  const origin = 'https://example.test';
  const ordinaryPath = '/docs/public%20report';
  const paths = [
    ordinaryPath, '/auth/fixture', '/oauth2/fixture', '/idp/sso/fixture',
    '/invite/fixture', '/invitation/fixture', '/oauth-callback/fixture',
    '/password-reset/fixture', '/resetPassword/fixture', '/account/%6cogin/fixture',
    '/account%2fverify-email/fixture', '//different.test/fixture',
  ];
  workspace.tabs = paths.map(path => ({
    ...newTab(),
    url: origin + path + '?secret-query#secret-fragment',
    title: 'secret-title',
  }));
  workspace.active = workspace.tabs[0].id;
  const encrypted = Buffer.from('synthetic-ciphertext');
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      assert.equal(value, origin + ordinaryPath);
      return encrypted;
    },
    decryptString(value) {
      assert.deepEqual(value, encrypted);
      return origin + ordinaryPath;
    },
  };

  const disk = JSON.stringify(snapshot(state, safeStorage));
  assert.equal(disk.includes(ordinaryPath), false);
  for (const marker of ['fixture', 'secret-query', 'secret-fragment', 'secret-title']) {
    assert.equal(disk.includes(marker), false, marker);
  }
  const saved = JSON.parse(disk);
  assert.equal(saved.workspaces[1].tabs[0].pathCiphertext, encrypted.toString('base64'));
  assert.deepEqual(restore(saved, safeStorage).workspaces[1].tabs.map(tab => tab.url),
    [origin + ordinaryPath, ...paths.slice(1).map(() => origin + '/')]);
  assert.ok(restore(saved, safeStorage).workspaces[1].tabs.every(tab => tab.title === 'example.test'));
});

test('restore falls back to the saved origin for legacy, unavailable or malformed paths', () => {
  const state = exampleState();
  const tab = state.workspaces[1].tabs[0];
  const origin = 'https://example.test/';
  tab.url = origin + 'invite/synthetic-fixture';
  tab.title = 'Synthetic invite';
  assert.equal(restore(state).workspaces[1].tabs[0].url, origin);

  tab.url = origin + 'docs';
  const unavailable = { isEncryptionAvailable: () => false, encryptString: assert.fail };
  const unavailableSave = snapshot(state, unavailable);
  assert.equal(unavailableSave.workspaces[1].tabs[0].url, origin);
  assert.equal(unavailableSave.workspaces[1].tabs[0].pathCiphertext, undefined);

  tab.url = origin;
  tab.pathCiphertext = 'Zml4dHVyZQ==';
  const available = { isEncryptionAvailable: () => true };
  assert.equal(restore(state, unavailable).workspaces[1].tabs[0].url, origin);
  assert.equal(restore(state, { ...available, decryptString: assert.fail }).workspaces[1].tabs[0].url, origin);
  const cannotEncrypt = { ...available, encryptString: assert.fail };
  tab.url = origin + 'docs';
  assert.equal(snapshot(state, cannotEncrypt).workspaces[1].tabs[0].pathCiphertext, undefined);
  tab.url = origin;
  for (const path of [
    '//different.test/docs', '/\\different.test/docs', 'https://different.test/docs',
    '/docs/../elsewhere', '/docs?secret', '/docs#secret', '/%zz', '/%2569nvite/fixture',
    '/callback/synthetic-fixture',
  ]) {
    const storage = { ...available, decryptString: () => origin.slice(0, -1) + path };
    assert.equal(restore(state, storage).workspaces[1].tabs[0].url, origin, path);
  }
  const otherOrigin = { ...available, decryptString: () => 'https://different.test/docs' };
  assert.equal(restore(state, otherOrigin).workspaces[1].tabs[0].url, origin);
  tab.pathCiphertext = 'invalid base64!';
  assert.equal(restore(state, { ...available, decryptString: () => '/docs' }).workspaces[1].tabs[0].url, origin);
});

async function startWithState(raw, {
  confirm, clearData, beforeCommit, beforeWindowCommit, unclean = false, windowState, locked = false, alreadyOwnsLock = false,
  appearance = defaultAppearance, beforeAppearanceCommit, getAppMetrics = () => [], saveDownload, permission,
  beforeWindowCreate, deferShellLoad = false, hidden, profiles, confirmRestart,
} = {}) {
  const app = new EventEmitter();
  let quit = false;
  const errors = [];
  let win;
  let focusedContents;
  let command;
  const writes = [];
  const visits = [];
  const visible = new Set();
  const tabViews = [];
  const windows = [];
  let menu;
  let savedRaw = raw;
  const lifecycle = [];
  const partitions = new Map();
  const cleanup = [];
  const allContents = [];
  let lockRequests = 0;
  const shellSession = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler(handler) { this.requestPermission = handler; },
    setPermissionCheckHandler(handler) { this.checkPermission = handler; },
    setDevicePermissionHandler(handler) { this.checkDevice = handler; },
    setDisplayMediaRequestHandler(handler) { this.requestDisplayMedia = handler; },
  });
  class Contents extends EventEmitter {
    constructor() {
      super();
      allContents.push(this);
      app.emit('web-contents-created', {}, this);
    }
    url = '';
    requests = [];
    ipc = { handle() {} };
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    setWindowOpenHandler(handler) { this.open = handler; }
    send(channel, ...args) { this.emit(channel, ...args); }
    focus() {
      focusedContents = this;
      this.focusCount = (this.focusCount ?? 0) + 1;
    }
    isFocused() { return focusedContents === this; }
    isAudioMuted() { return Boolean(this.muted); }
    setAudioMuted(value) { this.muted = value; }
    getURL() { return this.url; }
    getTitle() { return ''; }
    getZoomLevel() { return this.zoomLevel ?? 0; }
    setZoomLevel(level) { this.zoomLevel = level; }
    loadURL(url) {
      this.requests.push(url);
      this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
      return Promise.resolve();
    }
    stop() { this.stopped = true; }
    isDestroyed() { return Boolean(this.destroyed); }
    isCrashed() { return Boolean(this.crashed); }
    isLoading() { return Boolean(this.loading); }
    isCurrentlyAudible() { return Boolean(this.audible); }
    isBeingCaptured() { return Boolean(this.captured); }
    getOSProcessId() { return this.pid ?? 0; }
    close(options) {
      if (this.destroyed) return;
      this.closeOptions = options;
      if (options?.waitForBeforeUnload && this.beforeUnload) return this.beforeUnload();
      this.destroyed = true;
      this.emit('destroyed');
    }
  }
  class Window extends EventEmitter {
    constructor(options) {
      super();
      beforeWindowCreate?.(shellSession);
      win = this;
      windows.push(this);
      this.options = options;
      this.visible = options.show !== false;
      this.webContents = new Contents();
      focusedContents = this.webContents;
      this.on('blur', () => { this.focused = false; });
      this.on('focus', () => { this.focused = true; });
      this.focused = true;
      this.contentView = {
        addChildView: view => visible.add(view),
        removeChildView: view => visible.delete(view),
      };
      app.emit('browser-window-created', {}, this);
    }
    loadFile(file) {
      const contents = this.webContents;
      const url = require('node:url').pathToFileURL(file).href;
      contents.crashed = false;
      contents.mainFrame = {
        url,
        isDestroyed() { return Boolean(this.destroyed); },
        send: (channel, ...args) => contents.emit(channel, ...args),
      };
      contents.emit('did-navigate', {}, url);
      if (!deferShellLoad) contents.emit('did-finish-load');
      return Promise.resolve();
    }
    getContentSize() { return [1280, 820]; }
    setBounds(bounds) { this.bounds = bounds; }
    setTitleBarOverlay(overlay) { this.overlay = overlay; }
    getNormalBounds() { return { x: 20, y: 30, width: 880, height: 600 }; }
    isMinimized() { return false; }
    isMaximized() { return !!this.maximized; }
    maximize() { this.maximized = true; }
    isDestroyed() { return Boolean(this.destroyed); }
    isFocused() { return this.focused; }
    isFullScreen() { return Boolean(this.fullScreen); }
    setFullScreen(value) { this.fullScreen = value; }
    isVisible() { return this.visible; }
    hide() { this.visible = false; }
    show() { this.visible = true; this.emit('show'); }
    showInactive() { this.show(); }
    focus() {}
    close() {
      const event = cancellableEvent();
      this.emit('close', event);
      if (!event.defaultPrevented) this.destroy();
    }
    static getFocusedWindow() { return windows.find(window => window.webContents.isFocused()); }
    static getAllWindows() { return windows.filter(window => !window.isDestroyed()); }
    destroy() {
      this.destroyed = true;
      this.webContents.close();
      this.emit('closed');
    }
  }
  class TabView {
    constructor({ webPreferences }) {
      this.webPreferences = webPreferences;
      this.webContents = new Contents();
      this.webContents.session = webPreferences.session;
      tabViews.push(this);
    }
    setBounds(bounds) { this.bounds = bounds; }
    setVisible(value) { this.visible = value; }
    getVisible() { return this.visible; }
  }
  app.getPath = () => __dirname;
  app.getAppMetrics = getAppMetrics;
  app.whenReady = () => Promise.resolve();
  app.quit = () => { quit = true; };
  app.hasSingleInstanceLock = () => alreadyOwnsLock;
  app.requestSingleInstanceLock = () => {
    lockRequests++;
    return !locked;
  };
  const electron = {
    app,
    BrowserWindow: Window,
    webContents: { getAllWebContents: () => allContents.filter(page => !page.isDestroyed()) },
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1366, height: 768 } }) },
    WebContentsView: TabView,
    Menu: {
      setApplicationMenu() {},
      buildFromTemplate: items => ({ popup: () => { menu = items; } }),
    },
    dialog: {
      showErrorBox: (...message) => errors.push(message.join(' ')),
      showMessageBox: confirm,
      showMessageBoxSync: confirmRestart,
      showSaveDialogSync: saveDownload,
    },
    ipcMain: { handle: (_channel, handler) => { command = handler; } },
    session: {
      defaultSession: shellSession,
      fromPartition(id) {
        if (!partitions.has(id)) {
          partitions.set(id, Object.assign(new EventEmitter(), {
            setPermissionRequestHandler(handler) { this.requestPermission = handler; },
            setPermissionCheckHandler() {},
            setDevicePermissionHandler() {},
            setDisplayMediaRequestHandler() {},
            async clearData() { cleanup.push(['data', id]); await clearData?.(); },
            async clearAuthCache() { cleanup.push(['auth', id]); },
            async closeAllConnections() { cleanup.push(['connections', id]); },
          }));
        }
        return partitions.get(id);
      },
    },
  };
  const storage = {
    openStore(_dir, freshState, protector) {
      const state = raw === undefined ? freshState() : restore(JSON.parse(raw), protector);
      if (!state) throw new Error('Corrupt synthetic metadata');
      savedRaw = JSON.stringify(snapshot(state, protector));
      return {
        state, unclean, windowState,
        get appearance() { return appearance; },
        saveAppearance(next) {
          beforeAppearanceCommit?.(next);
          appearance = structuredClone(next);
        },
        library: { visit: (...entry) => visits.push(entry), download: () => true, permission },
        save(next) {
          const pending = snapshot(next, protector);
          writes.push(pending);
          beforeCommit?.(pending);
          savedRaw = JSON.stringify(pending);
        },
        saveWindow(bounds) {
          beforeWindowCommit?.(bounds);
          lifecycle.push(bounds);
        },
        close(clean) { lifecycle.push(clean); },
      };
    },
  };
  const file = require.resolve('../src/main.cjs');
  const load = compileFunction(fs.readFileSync(file, 'utf8'), ['require', '__dirname'], { filename: file });
  const fromMain = require('node:module').createRequire(file);
  const modules = { electron, './storage.cjs': storage };
  if (hidden) modules['./panic.cjs'] = { installPanic: () => ({ hidden, restoreAfterCancelledQuit() {} }) };
  if (profiles) modules['./privacy.cjs'] = { ...fromMain('./privacy.cjs'), openProfiles: () => profiles };
  load(name => modules[name] ?? fromMain(name), require('node:path').dirname(file));
  await new Promise(resolve => setImmediate(resolve));
  return { app, lifecycle, win, quit, error: errors.at(-1), errors, visible, tabViews, visits, writes, command, partitions, cleanup, lockRequests,
    windows, didQuit: () => quit, getMenu: () => menu, getSavedRaw: () => savedRaw };
}

function cancellableEvent() {
  return { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
}

test('profile switch waits for private transfers, including ones started during confirmation', async () => {
  let prompts = 0;
  let confirmRestart = () => 0;
  const target = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Other' };
  const root = { id: 'default', name: 'Default' };
  const { win, command, tabViews, windows, didQuit } = await startWithState(undefined, {
    profiles: { current: root.id, directory: __dirname, list: () => [root, target] },
    saveDownload: () => require('node:path').resolve('fixture.txt'),
    confirmRestart: () => { prompts++; return confirmRestart(); },
  });
  const shell = win.webContents;
  const run = (name, arg) => command({ sender: shell, senderFrame: shell.mainFrame }, name, arg);
  const scope = { workspaceId: run('get').active };
  assert.equal(run('manage', true), true);
  assert.equal(run('privateWindow', scope), true);
  const page = tabViews.at(-1).webContents;
  function download() {
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'fixture.txt', setSavePath() {}, cancel() {},
    });
    page.session.emit('will-download', { preventDefault: assert.fail }, item, page);
    return item;
  }
  const switchProfile = () => run('profileSwitch', { ...scope, id: target.id });
  const active = download();
  assert.equal(switchProfile(), false);
  assert.equal(prompts, 0, 'Should skip the restart prompt during a private transfer');
  active.emit('done', {}, 'completed');
  let late;
  confirmRestart = () => {
    late = download();
    return 1;
  };
  assert.equal(switchProfile(), false);
  late.emit('done', {}, 'cancelled');
  confirmRestart = () => 1;
  assert.equal(switchProfile(), true);
  download();
  await new Promise(setImmediate);
  assert.equal(didQuit(), false);
  windows.at(-1).destroy();
  assert.equal(switchProfile(), true);
  await new Promise(setImmediate);
  assert.equal(didQuit(), true);
});

for (const vetoAt of ['before-quit', 'close', 'workspace popup', 'private popup']) {
  test(`profile restart cancelled by ${vetoAt} clears the switch and restores F12`, async () => {
    const target = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Other' };
    const root = { id: 'default', name: 'Default' };
    const selected = [];
    const { app, win, command, tabViews, windows, lifecycle } = await startWithState(undefined, {
      profiles: { current: root.id, directory: __dirname, list: () => [root, target], select: id => selected.push(id) },
      confirmRestart: () => 1,
    });
    const shell = win.webContents;
    const run = (name, arg) => command({ sender: shell, senderFrame: shell.mainFrame }, name, arg);
    const scope = { workspaceId: run('get').active };
    assert.equal(run('manage', true), true);
    let popup;
    if (vetoAt.endsWith('popup')) {
      if (vetoAt === 'private popup') assert.equal(run('privateWindow', scope), true);
      popup = deliverPopup(tabViews.at(-1).webContents);
      app.emit('browser-window-created', {}, popup);
    }
    if (vetoAt === 'before-quit') app.once('before-quit', event => event.preventDefault());
    if (vetoAt === 'close') win.on('close', event => event.preventDefault());
    const f12 = contents => contents.emit('before-input-event', cancellableEvent(), { type: 'keyDown', key: 'F12' });
    let attempts = 0;
    app.quit = () => {
      attempts++;
      const beforeQuit = cancellableEvent();
      app.emit('before-quit', beforeQuit);
      if (beforeQuit.defaultPrevented) return;
      const close = cancellableEvent();
      win.emit('close', close);
      if (close.defaultPrevented) return;
      if (vetoAt === 'private popup') windows.at(-1).close();
      const unload = cancellableEvent();
      popup.webContents.emit('will-prevent-unload', unload);
      assert.equal(unload.defaultPrevented, false);
    };
    assert.equal(run('profileSwitch', { ...scope, id: target.id }), true);
    if (vetoAt === 'private popup') {
      f12(shell);
      assert.equal(win.isVisible(), false);
    }
    await new Promise(setImmediate);
    assert.equal(attempts, 1);
    assert.equal(win.isVisible(), true, 'A cover closed during a quit restores surviving windows after the veto');
    f12(shell);
    assert.equal(win.isVisible(), false);
    f12(windows.at(-1).webContents);
    assert.equal(win.isVisible(), true, 'F12 restores the browser after the cancelled quit');
    assert.equal(run('privacy', scope).current, root.id);
    app.emit('before-quit', cancellableEvent());
    app.emit('will-quit');
    assert.equal(lifecycle.at(-1), true);
    assert.deepEqual(selected, []);
  });
}

for (const ordinaryQuit of [false, true]) {
  test(`profile restart ${ordinaryQuit ? 'does not take over an ordinary quit' : 'selects and relaunches after a clean quit'}`, async () => {
    const target = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Other' };
    const root = { id: 'default', name: 'Default' };
    const selected = [];
    const { app, win, command, tabViews } = await startWithState(undefined, {
      profiles: { current: root.id, directory: __dirname, list: () => [root, target], select: id => selected.push(id) },
      confirmRestart: () => 1,
    });
    const shell = win.webContents;
    const run = (name, arg) => command({ sender: shell, senderFrame: shell.mainFrame }, name, arg);
    const scope = { workspaceId: run('get').active };
    const popup = deliverPopup(tabViews[0].webContents);
    app.emit('browser-window-created', {}, popup);
    popup.webContents.on('will-prevent-unload', event => event.preventDefault());
    let relaunches = 0;
    let attempts = 0;
    app.relaunch = () => { relaunches++; };
    app.quit = () => {
      attempts++;
      app.emit('before-quit', cancellableEvent());
      const unload = cancellableEvent();
      popup.webContents.emit('will-prevent-unload', unload);
      assert.equal(unload.defaultPrevented, true);
      setImmediate(() => app.emit('will-quit'));
    };
    assert.equal(run('manage', true), true);
    assert.equal(run('profileSwitch', { ...scope, id: target.id }), true);
    if (ordinaryQuit) app.quit();
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    assert.equal(attempts, 1);
    assert.deepEqual(selected, ordinaryQuit ? [] : [target.id]);
    assert.equal(relaunches, ordinaryQuit ? 0 : 1);
  });
}

test('panic preserves existing workspace navigation while blocking new popups', async () => {
  let paused = false;
  const { tabViews } = await startWithState(undefined, { hidden: () => paused });
  const page = tabViews[0].webContents;
  const existing = deliverPopup(page).webContents;
  const url = 'https://example.test/redirect';
  const late = deliverPopup(page, { url, defer: true });
  paused = true;
  for (const contents of [page, existing]) {
    for (const name of ['will-navigate', 'will-redirect']) {
      contents.emit(name, { url, preventDefault: assert.fail });
      assertPrevented(contents, name, 'file:///untrusted');
    }
    assert.equal(contents.open({ url }).action, 'deny');
  }
  page.emit('did-create-window', late, { url });
  assert.equal(late.isDestroyed(), true);
  paused = false;
  assert.equal(page.open({ url }).action, 'allow');
});

function commitPage(page, url) {
  page.url = url;
  page.emit('did-navigate', {}, url);
  page.emit('did-stop-loading');
}

test('background links keep the selected tab and explicit dialogs retain popup handling', async () => {
  const { win, command, tabViews } = await startWithState();
  const sender = win.webContents;
  const workspace = () => {
    const state = command({ sender, senderFrame: sender.mainFrame }, 'get');
    return state.workspaces.find(w => w.id === state.active);
  };
  const original = workspace().active;
  const page = tabViews[0].webContents;
  const url = 'https://example.test/linked';
  assert.equal(page.open({ url: 'file:///blocked', disposition: 'foreground-tab' }).action, 'deny');
  assert.equal(page.open({ url, disposition: 'foreground-tab', features: 'popup=yes' }).createWindow, undefined);
  assert.equal(page.open({ url: 'about:blank', disposition: 'foreground-tab' }).createWindow, undefined);
  const link = page.open({ url, disposition: 'background-tab' });
  const linked = link.createWindow({});
  commitPage(linked, url);
  assert.equal(workspace().active, original);
  assert.equal(workspace().tabs.length, 2);
  assert.equal(workspace().tabs[1].url, url);
  assert.equal(linked.session, page.session);
});

test('shell, tabs and auth popups use explicit secure renderer preferences', async () => {
  const { win, tabViews } = await startWithState();
  const tab = tabViews[0];
  const { action, overrideBrowserWindowOptions } = tab.webContents.open({ url: 'https://example.test/' });
  assert.equal(action, 'allow');
  for (const preferences of [win.options.webPreferences, tab.webPreferences, overrideBrowserWindowOptions.webPreferences]) {
    assert.equal(preferences.allowRunningInsecureContent, false);
    assert.equal(preferences.sandbox, true);
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.webSecurity, true);
    assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.nodeIntegrationInSubFrames, false);
    assert.equal(preferences.nodeIntegrationInWorker, false);
    assert.equal(preferences.webviewTag, false);
    assert.equal(preferences.experimentalFeatures, false);
  }
  assert.match(win.options.webPreferences.preload, /[\\/]src[\\/]preload\.cjs$/);
  assert.equal(Object.hasOwn(tab.webPreferences, 'preload'), false);
  assert.equal(Object.hasOwn(overrideBrowserWindowOptions.webPreferences, 'preload'), false);
});

function assertPrevented(emitter, name, ...args) {
  let blocked = false;
  emitter.emit(name, { preventDefault: () => { blocked = true; } }, ...args);
  assert.equal(blocked, true, name);
}

test('shell session denies permissions and downloads before window creation', async () => {
  let policy;
  const { win, tabViews } = await startWithState(undefined, {
    beforeWindowCreate(session) {
      policy = {
        session, check: session.checkPermission, request: session.requestPermission,
        device: session.checkDevice, display: session.requestDisplayMedia, download: session.listeners('will-download')[0],
      };
    },
  });
  const shell = win.webContents;
  assert.equal(win.options.webPreferences.session, policy.session);
  assert.notEqual(tabViews[0].webContents.session, policy.session);
  assert.equal(policy.check(shell, 'media', shell.mainFrame.url, {}), false);
  assert.equal(policy.check(null, 'notifications', shell.mainFrame.url, {}), false);
  assert.equal(policy.device({ deviceType: 'hid' }), false);
  const decisions = [];
  policy.request(shell, 'media', value => decisions.push(value), {});
  policy.display({ videoRequested: true }, value => decisions.push(value));
  assert.deepEqual(decisions, [false, {}]);
  assert.equal(typeof policy.download, 'function');
  assertPrevented(policy.session, 'will-download', {}, shell);
});

test('shell blocks frame navigation, redirects and popups, and all surfaces block webviews', async () => {
  const { win, tabViews } = await startWithState();
  const shell = win.webContents;
  const tab = tabViews[0].webContents;
  const url = 'https://example.test/';
  assert.deepEqual(shell.open({ url }), { action: 'deny' });
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    assertPrevented(shell, name, url);
  }
  const popup = deliverPopup(tab, { url }).webContents;
  for (const contents of [shell, tab, popup]) assertPrevented(contents, 'will-attach-webview', {}, { src: url });
  for (const contents of [tab, popup]) {
    let prevented = false;
    contents.emit('will-redirect', { url, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false);
    assert.equal(contents.open({ url }).action, 'allow');
  }
});

test('shell IPC commands require the exact live main frame and bundled URL', async () => {
  const { win, tabViews, command } = await startWithState();
  const shell = win.webContents;
  const frame = shell.mainFrame;
  const url = frame.url;
  const event = { sender: shell, senderFrame: frame };
  const reject = candidate => assert.throws(() => command(candidate, 'get'), /Unauthorized/);
  assert.ok(command(event, 'get'));
  assert.equal(command(event, 'get').build.updates, false);
  assert.equal(command(event, 'chooseUpdate'), false);
  assert.equal(command(event, 'chooseUpdate', 'C:\\untrusted.msi'), false);
  assert.throws(() => command({ ...event, sender: tabViews[0].webContents }, 'chooseUpdate'), /Unauthorized/);
  assert.throws(() => command({ ...event, senderFrame: { ...frame } }, 'chooseUpdate'), /Unauthorized/);
  reject({ ...event, sender: tabViews[0].webContents });
  reject({ ...event, senderFrame: { ...frame } });
  reject({ ...event, senderFrame: null });
  for (const invalid of ['', 'https://example.test/index.html', `${url}#fragment`, `${url}?query`]) {
    frame.url = invalid;
    reject(event);
  }
  frame.url = url;
  for (const [target, flag] of [[shell, 'crashed'], [frame, 'detached'], [frame, 'destroyed'],
    [shell, 'destroyed'], [win, 'destroyed']]) {
    target[flag] = true;
    reject(event);
    target[flag] = false;
  }
  assert.ok(command(event, 'get'));
});

test('shell IPC pulls work during startup and recovery, and pushes require a ready trusted frame', async () => {
  const { win, command, tabViews, visible } = await startWithState(undefined, {
    deferShellLoad: true, saveDownload: () => undefined,
  });
  const shell = win.webContents;
  const original = shell.mainFrame;
  const url = original.url;
  const messages = [];
  for (const name of ['state', 'focus-address', 'library-open', 'settings-open', 'resources-open', 'downloads-changed']) {
    shell.on(name, () => messages.push(name));
  }
  const run = (name, arg) => command({ sender: shell, senderFrame: shell.mainFrame }, name, arg);
  function shortcuts() {
    for (const key of ['l', 'j', ',', 'Escape']) {
      shell.emit('before-input-event', { preventDefault() {} }, {
        type: 'keyDown', key, control: key !== 'Escape', shift: key === 'Escape',
      });
    }
  }
  assert.ok(run('get'));
  assert.equal(run('searchEngine', 'bing'), true);
  shortcuts();
  assert.deepEqual(messages, []);

  shell.emit('did-finish-load');
  assert.ok(messages.splice(0).includes('state'));
  const page = tabViews[0].webContents;
  const origin = 'https://example.test';
  page.mainFrame = { origin };
  commitPage(page, origin + '/');
  assert.ok(messages.splice(0).includes('state'));
  const download = {
    getURL: () => origin + '/file', getFilename: () => 'fixture.txt',
  };
  shortcuts();
  assertPrevented(page.session, 'will-download', download, page);
  assert.deepEqual(messages.splice(0), [
    'focus-address', 'library-open', 'settings-open', 'resources-open', 'downloads-changed',
  ]);

  original.url = url + '#unexpected';
  shortcuts();
  commitPage(page, origin + '/other');
  assertPrevented(page.session, 'will-download', download, page);
  assert.deepEqual(messages, []);
  original.url = url;
  shell.mainFrame = { ...original };
  shortcuts();
  assert.deepEqual(messages, []);
  shell.mainFrame = original;

  shell.crashed = true;
  shell.emit('render-process-gone', {}, { reason: 'crashed' });
  const recovered = shell.mainFrame;
  assert.notEqual(recovered, original);
  assert.equal(visible.size, 0);
  assert.throws(() => command({ sender: shell, senderFrame: original }, 'get'), /Unauthorized/);
  assert.ok(run('get'));
  assert.equal(run('searchEngine', 'google'), true);
  shortcuts();
  assert.deepEqual(messages, []);

  recovered.url = url + '?unexpected';
  shell.emit('did-finish-load');
  assert.throws(() => run('get'), /Unauthorized/);
  assert.equal(visible.size, 0);
  assert.deepEqual(messages, []);
  recovered.url = url;
  shell.emit('did-finish-load');
  assert.equal(visible.size, 1);
  assert.ok(messages.length > 0 && messages.every(name => name === 'state'));
});

async function suspensionFixture(options) {
  const state = exampleState();
  const [other, workspace] = state.workspaces;
  const browser = await startWithState(JSON.stringify(state), options);
  const { win, tabViews, command } = browser;
  const sender = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  const run = (name, arg) => command(sender, name, arg);
  const page = tabViews[0].webContents;
  const url = 'https://example.test/docs';
  run('navigate', url);
  commitPage(page, url);
  assert.equal(run('tab'), true);
  commitPage(tabViews[1].webContents, 'about:blank');
  const scope = { workspaceId: workspace.id, tabId: workspace.active };
  return { ...browser, run, page, url, scope, other,
    suspend: () => run('suspendTab', scope), resources: () => run('resources', { workspaceId: scope.workspaceId }) };
}

test('suspension asks for consent before closing an inactive committed page', async () => {
  const warnings = [];
  const browser = await suspensionFixture({
    confirm: async (_win, options) => {
      warnings.push(options);
      return { response: 0 };
    },
  });
  assert.equal(await browser.suspend(), false);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0].buttons, ['Cancel', 'Suspend']);
  assert.equal(warnings[0].defaultId, 0);
  assert.equal(warnings[0].cancelId, 0);
  assert.ok(warnings[0].message.includes(new URL(browser.url).host));
  assert.equal(warnings[0].message.includes(browser.url), false);
  assert.match(warnings[0].detail, /unsaved work.*back\/forward.*GET/i);
  assert.equal(browser.page.isDestroyed(), false);
});

test('suspension waits for destruction and resumes with a fresh history in the same partition', async () => {
  const { run, page, suspend, resources, tabViews, scope, url, visits, getSavedRaw } = await suspensionFixture({
    confirm: async () => ({ response: 1 }),
  });
  const finishClose = Promise.withResolvers();
  page.beforeUnload = () => finishClose.resolve();
  const suspended = suspend();
  await finishClose.promise;
  assert.deepEqual(page.closeOptions, { waitForBeforeUnload: true });
  assert.equal(resources().tabs[0].status, 'inactive');
  assert.equal(resources().tabs[0].reason, 'Suspension in progress');
  assert.equal(tabViews[1].webContents.isDestroyed(), false);
  page.close();
  assert.equal(await suspended, true);
  assert.deepEqual(resources().tabs[0], {
    id: scope.tabId, status: 'suspended', reason: 'Select to reload', cpu: null, memory: null, shared: false,
  });
  assert.equal(tabViews.length, 2);
  run('searchEngine', 'bing');
  assert.equal(getSavedRaw().includes('suspended'), false);
  assert.equal(run('select', scope.tabId), true);
  assert.equal(tabViews.length, 3);
  const resumed = tabViews[2].webContents;
  assert.equal(tabViews[2].webPreferences.backgroundThrottling, true);
  assert.equal(resumed.session, page.session);
  assert.deepEqual(resumed.requests, [url]);
  assert.equal(resources().tabs[0].status, 'loading');
  commitPage(resumed, url);
  assert.equal(resources().tabs[0].status, 'active');
  const tab = run('get').workspaces[1].tabs[0];
  assert.equal(tab.suspended, undefined);
  assert.equal(tab.canGoBack, false);
  assert.equal(tab.canGoForward, false);
  assert.deepEqual(visits, [[scope.workspaceId, url]]);
});

test('suspension respects a beforeunload veto and retains the original view', async () => {
  const { page, suspend, run, scope, resources, tabViews, visible } = await suspensionFixture({
    confirm: async () => ({ response: 1 }),
  });
  const closing = Promise.withResolvers();
  page.beforeUnload = () => closing.resolve();
  const oldListeners = page.listenerCount('destroyed');
  const pending = suspend();
  await closing.promise;
  assert.equal(run('select', scope.tabId), true);
  assert.equal(visible.size, 0);
  page.emit('will-prevent-unload', { preventDefault: assert.fail });
  assert.equal(await pending, false);
  assert.equal(page.isDestroyed(), false);
  assert.equal(page.listenerCount('will-prevent-unload'), 0);
  assert.equal(page.listenerCount('destroyed'), oldListeners);
  assert.equal(resources().tabs[0].status, 'active');
  assert.equal(visible.has(tabViews[0]), true);
  assert.equal(tabViews.length, 2);
});

test('suspension rejects duplicate prompts and stale consent', async t => {
  const cases = {
    'same URL navigation': ({ page, url }) => {
      page.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
      commitPage(page, url);
    },
    'same document history navigation': ({ page, url }) => page.emit('did-navigate-in-page', {}, url, true),
    'selected target': ({ run, scope }) => run('select', scope.tabId),
    'workspace switch': ({ run, other }) => run('workspace', other.id),
    'media started while warning is open': ({ page }) => page.emit('media-started-playing'),
    'renderer crash': ({ page }) => page.emit('render-process-gone', {}, { reason: 'crashed' }),
  };
  for (const [name, invalidate] of Object.entries(cases)) {
    await t.test(name, async () => {
      const warning = Promise.withResolvers();
      let prompts = 0;
      const browser = await suspensionFixture({ confirm: () => { prompts++; return warning.promise; } });
      const suspension = browser.suspend();
      assert.equal(await browser.suspend(), false);
      assert.equal(prompts, 1);
      invalidate(browser);
      warning.resolve({ response: 1 });
      assert.equal(await suspension, false);
      assert.equal(browser.page.closeOptions, undefined);
      if (name !== 'renderer crash') assert.equal(browser.page.isDestroyed(), false);
    });
  }
});

test('resource commands enforce shell and workspace scope and Shift+Esc obeys shortcut guards', async () => {
  const { run, win, command, other, scope, page, tabViews } = await suspensionFixture({ confirm: assert.fail });
  const current = { workspaceId: scope.workspaceId };
  assert.throws(() => command({ sender: page, senderFrame: win.webContents.mainFrame }, 'resources', current), /Unauthorized/);
  assert.throws(() => command({ sender: win.webContents, senderFrame: { ...win.webContents.mainFrame } },
    'suspendTab', scope), /Unauthorized/);
  assert.equal(run('resources', { workspaceId: other.id }), false);
  assert.equal(run('resources', { ...current, tabId: scope.tabId }), false);
  assert.equal(run('suspendTab', { ...scope, tabId: other.active }), false);
  assert.equal(run('suspendTab', { ...scope, workspaceId: other.id }), false);
  assert.equal(run('suspendTab', { ...scope, unused: true }), false);
  assert.equal(run('suspendTab', { ...scope, tabId: run('get').workspaces[1].active }), false);
  let events = 0;
  win.webContents.on('resources-open', () => { events++; });
  const input = { key: 'Escape', type: 'keyDown', shift: true };
  const event = { preventDefault() {} };
  page.emit('before-input-event', event, input);
  tabViews[1].webContents.emit('before-input-event', event, input);
  win.webContents.emit('before-input-event', event, { ...input, isAutoRepeat: true });
  win.webContents.emit('before-input-event', event, { ...input, meta: true });
  run('manage', true);
  win.webContents.emit('before-input-event', event, input);
  assert.equal(events, 1);
});

test('active downloads, playback, capture and child popups block suspension', async () => {
  const { page, resources, suspend } = await suspensionFixture({
    confirm: assert.fail, saveDownload: () => require('node:path').resolve('fixture.txt'),
  });
  const item = Object.assign(new EventEmitter(), {
    getURL: () => 'https://example.test/file', getFilename: () => 'fixture.txt', setSavePath() {},
  });
  page.session.emit('will-download', { preventDefault: assert.fail }, item, page);
  assert.match(resources().tabs[0].reason, /download/i);
  assert.equal(await suspend(), false);
  item.emit('done', {}, 'completed');

  page.emit('media-started-playing');
  page.emit('media-started-playing');
  page.emit('media-paused');
  assert.equal(resources().tabs[0].reason, 'Playing media');
  assert.equal(await suspend(), false);
  page.emit('media-paused');
  page.audible = true;
  assert.equal(await suspend(), false);
  page.audible = false;
  page.captured = true;
  assert.match(resources().tabs[0].reason, /captured/i);
  assert.equal(await suspend(), false);
  page.captured = false;
  const popup = deliverPopup(page);
  assert.match(resources().tabs[0].reason, /popup/i);
  assert.equal(await suspend(), false);
  popup.webContents.close();
  assert.equal(resources().tabs[0].reason, null);
});

test('granted silent media requests protect the document until a main frame commit', async t => {
  for (const [mediaType, key] of [['audio', 'microphone'], ['video', 'camera']]) {
    await t.test(key, async () => {
      let allow = false;
      const { page, resources, run, scope, suspend, url } = await suspensionFixture({
        confirm: assert.fail,
        permission: (owner, site, name) => allow && owner === scope.workspaceId && site === new URL(url).origin
          && name === key ? 'allow' : undefined,
      });
      page.mainFrame = { origin: new URL(url).origin };
      const otherTab = run('get').workspaces[1].active;
      function request(expected) {
        assert.equal(run('select', scope.tabId), true);
        let result;
        page.session.requestPermission(page, 'media', granted => { result = granted; }, {
          requestingUrl: page.getURL(), isMainFrame: true, mediaTypes: [mediaType],
        });
        assert.equal(result, expected);
        assert.equal(run('select', otherTab), true);
      }
      const reason = () => resources().tabs[0].reason;
      request(false);
      assert.equal(reason(), null);
      allow = true;
      request(true);
      assert.match(reason(), /microphone\/camera access/i);
      assert.equal(await suspend(), false);

      const inPage = url + '/same-document';
      page.url = inPage;
      page.emit('did-navigate-in-page', {}, inPage, true);
      assert.match(reason(), /microphone\/camera access/i);
      const provisional = url + '/aborted';
      page.emit('did-start-navigation', { url: provisional, isMainFrame: true, isSameDocument: false });
      page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', provisional, true);
      page.emit('did-stop-loading');
      assert.match(reason(), /microphone\/camera access/i);
      assert.equal(await suspend(), false);

      commitPage(page, inPage);
      assert.equal(reason(), null);
    });
  }
});

test('resources explain why lazy, pinned, loading, mismatched and unsafe tabs cannot suspend', async () => {
  const state = exampleState();
  const workspace = state.workspaces[1];
  const lazy = { ...newTab(), url: 'https://lazy.example.test/' };
  workspace.tabs.push(lazy);
  const { command, win, tabViews } = await startWithState(JSON.stringify(state), { confirm: assert.fail });
  const sender = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  const run = (name, arg) => command(sender, name, arg);
  const scope = { workspaceId: workspace.id };
  const tabId = workspace.active;
  const rows = () => run('resources', scope).tabs;
  assert.equal(rows()[1].status, 'unloaded');
  assert.equal(await run('suspendTab', { ...scope, tabId: lazy.id }), false);
  const page = tabViews[0].webContents;
  const sensitive = 'https://example.test/?token=fixture';
  run('navigate', sensitive);
  run('tab');
  const suspend = () => run('suspendTab', { ...scope, tabId });
  assert.equal(rows()[0].status, 'loading');
  assert.equal(await suspend(), false);
  commitPage(page, sensitive);
  assert.match(rows()[0].reason, /safely reopened/i);
  assert.equal(await suspend(), false);
  page.url = 'https://example.test/';
  assert.match(rows()[0].reason, /address is changing/i);
  assert.equal(await suspend(), false);
  commitPage(page, page.url);
  assert.equal(run('pin', tabId), true);
  assert.equal(rows()[0].reason, 'Pinned tab');
  assert.equal(await suspend(), false);
  page.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(rows()[0].status, 'error');
  assert.equal(await suspend(), false);
});

test('resources include only current workspace tabs and indicate shared or missing renderer metrics', async () => {
  let calls = 0;
  const metric = (pid, workingSetSize) => ({ pid, cpu: { percentCPUUsage: 12 }, memory: { workingSetSize } });
  const { page, tabViews, other, run, resources, scope } = await suspensionFixture({
    getAppMetrics: () => { calls++; return [metric(2100, 1024), metric(2200, 2048)]; },
  });
  assert.equal(calls, 0);
  page.pid = tabViews[1].webContents.pid = 2100;
  const result = resources();
  assert.deepEqual({ cpu: result.cpu, memory: result.memory, processes: result.processes }, { cpu: null, memory: 3, processes: 2 });
  assert.deepEqual(result.tabs[0], { id: scope.tabId, status: 'inactive', reason: null, cpu: null, memory: 1, shared: true });
  assert.equal(result.tabs[1].status, 'blank');
  assert.equal(result.tabs[1].shared, true);
  assert.equal(run('workspace', other.id), true);
  assert.equal(resources(), false);
  commitPage(tabViews[2].webContents, 'about:blank');
  const scoped = run('resources', { workspaceId: other.id });
  assert.deepEqual(scoped.tabs, [{ id: other.active, status: 'blank', reason: 'Blank tab', cpu: null, memory: null, shared: false }]);
  assert.equal(calls, 1);
});

test('sampler caches bursts and primes CPU after idle, missing readings and PID reuse', () => {
  let time = 0;
  let calls = 0;
  let creationTime = 2;
  let missing = false;
  const sample = createResourceSampler(() => {
    calls++;
    if (missing) return [];
    return [
      { pid: 8, creationTime: 1, cpu: { percentCPUUsage: 4 }, memory: { workingSetSize: 512 } },
      { pid: 9, creationTime, cpu: { percentCPUUsage: 12 }, memory: { workingSetSize: 2048 } },
    ];
  }, () => time);
  const first = sample();
  assert.equal(first.cpu, null);
  assert.equal(first.process(9).cpu, null);
  assert.equal(first.memory, 2.5);
  time = 200;
  assert.equal(sample(), first);
  assert.equal(calls, 1);
  time = 2000;
  assert.equal(sample().cpu, 16);
  creationTime++;
  time = 4000;
  assert.equal(sample().process(9).cpu, null);
  assert.equal(sample().process(8).cpu, 4);
  time = 14000;
  assert.equal(sample().cpu, null);
  time = 16000;
  assert.equal(sample().cpu, 16);
  missing = true;
  time = 18000;
  assert.equal(sample().processes, 0);
  assert.equal(sample().memory, null);
  missing = false;
  time = 20000;
  assert.equal(sample().cpu, null);
});

function deliverPopup(opener, {
  url = 'about:blank', committedURL = '', frameOrigin, partition = opener.session, defer = false,
} = {}) {
  const options = opener.open({ url }).overrideBrowserWindowOptions;
  const popup = new EventEmitter();
  popup.webContents = new opener.constructor();
  popup.webContents.session = partition;
  popup.webContents.url = committedURL;
  if (frameOrigin !== undefined) popup.webContents.mainFrame = { origin: frameOrigin };
  popup.setTitle = title => { popup.title = title; };
  popup.setTitle(options?.title);
  popup.isDestroyed = () => popup.webContents.isDestroyed();
  popup.updatePageTitle = title => {
    let prevented = false;
    popup.emit('page-title-updated', { preventDefault: () => { prevented = true; } }, title);
    if (!prevented) popup.setTitle(title);
  };
  if (!defer) opener.emit('did-create-window', popup, { url });
  return popup;
}

test('fixed provider commands reject invalid payloads and accept only the current usable workspace', () => {
  const state = exampleState();
  const [personal, work] = state.workspaces;
  const valid = { workspaceId: work.id, provider: 'google' };
  for (const provider of ['google', 'chatgpt']) {
    assert.equal(canRun(state, 'openProvider', { ...valid, provider }), true);
  }
  for (const payload of [
    undefined, null, [], 'google', {}, { provider: 'google' }, { workspaceId: work.id },
    { ...valid, workspaceId: personal.id }, { ...valid, workspaceId: work.id.toUpperCase() },
    { ...valid, provider: 'Google' }, { ...valid, provider: 'constructor' },
    { ...valid, provider: 'https://accounts.google.com/' }, { ...valid, url: 'https://example.test/' },
    { ...valid, label: 'Other' }, Object.create(valid),
  ]) {
    assert.equal(canRun(state, 'openProvider', payload), false);
  }
  for (const key of ['archived', 'deleting']) {
    const unusable = structuredClone(state);
    unusable.workspaces[1][key] = true;
    assert.equal(canRun(unusable, 'openProvider', valid), false);
  }
  work.id = state.active = 'malformed';
  assert.equal(canRun(state, 'openProvider', { ...valid, workspaceId: work.id }), false);
});

test('trusted appearance command requires a complete settings object and publishes only after saving', async () => {
  const initial = {
    theme: 'midnight', accent: 'blue', wallpaper: 'orbit', clock: 'hidden',
    quickLinks: false, reduceMotion: true, density: 'compact',
  };
  const next = {
    theme: 'plum', accent: 'teal', wallpaper: 'solid', clock: '12h',
    quickLinks: true, reduceMotion: false, density: 'comfortable',
  };
  const attempts = [];
  let failCommit = true;
  const { win, command, writes } = await startWithState(undefined, {
    appearance: initial,
    beforeAppearanceCommit(value) {
      attempts.push(value);
      if (failCommit) throw new Error('synthetic appearance save failure');
    },
  });
  const shell = win.webContents;
  const event = { sender: shell, senderFrame: shell.mainFrame };
  const run = (name, arg) => command(event, name, arg);
  const emitted = [];
  shell.on('state', value => emitted.push(structuredClone(value)));
  assert.deepEqual(run('get').appearance, initial);
  if (process.platform === 'win32') {
    assert.deepEqual(win.options.titleBarOverlay, { height: 46, color: '#0b1321', symbolColor: '#ececf5' });
  }
  assert.throws(() => command({ ...event, senderFrame: { ...shell.mainFrame } }, 'setAppearance', next), /Unauthorized/);
  for (const invalid of [
    undefined, null, [], 'plum', { theme: 'plum' }, Object.create(next),
    { ...next, wallpaper: 'https://example.test/' }, { ...next, wallpaper: 'C:\\wallpaper.png' },
    { ...next, theme: 'constructor' }, { ...next, accent: '#abcdef' }, { ...next, clock: 12 },
    { ...next, quickLinks: 1 }, { ...next, reduceMotion: 'false' }, { ...next, density: 'dense' },
    { ...next, style: '' }, { ...next, [Symbol('extra')]: true },
  ]) {
    assert.equal(run('setAppearance', invalid), false);
  }
  for (const key of Object.keys(next)) {
    const partial = { ...next };
    delete partial[key];
    assert.equal(run('setAppearance', partial), false, key);
  }
  assert.deepEqual(attempts, []);
  assert.equal(run('setAppearance', next), false);
  assert.deepEqual(run('get').appearance, initial);
  assert.deepEqual(emitted, []);
  assert.equal(win.overlay, undefined);
  failCommit = false;
  assert.equal(run('setAppearance', next), true);
  assert.deepEqual(attempts, [next, next]);
  assert.deepEqual(run('get').appearance, next);
  assert.deepEqual(emitted.map(value => value.appearance), [next]);
  assert.deepEqual(writes, []);
  if (process.platform === 'win32') {
    assert.deepEqual(win.overlay, { height: 46, color: '#191120', symbolColor: '#ececf5' });
  }
  assert.equal(run('searchEngine', 'bing'), true);
  assert.deepEqual(run('get').appearance, next);
});

test('provider commands save fresh tabs before loading and defer manager launches until attachment', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  work.tabs[0].pinned = true;
  let failCommit = false;
  const { win, command, visible, tabViews, getSavedRaw } = await startWithState(JSON.stringify(initial), {
    beforeCommit() { if (failCommit) throw new Error('synthetic commit failure'); },
  });
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [oldView] = visible;
  const launch = (provider, workspaceId = work.id) => run('openProvider', { workspaceId, provider });
  assert.equal(run('updateWorkspace', { id: work.id, name: work.name, color: work.color, label: 'Manual identity' }), true);
  const before = structuredClone(run('get'));
  const savedBefore = getSavedRaw();
  failCommit = true;
  assert.equal(launch('google'), false);
  assert.deepEqual(run('get'), before);
  assert.equal(getSavedRaw(), savedBefore);
  assert.deepEqual([...visible], [oldView]);
  assert.deepEqual(tabViews, [oldView]);
  assert.deepEqual(oldView.webContents.requests, ['about:blank']);

  failCommit = false;
  assert.equal(launch('google', personal.id), false);
  assert.equal(launch('google'), true);
  const [google] = visible;
  const savedWork = JSON.parse(getSavedRaw()).workspaces[1];
  assert.equal(savedWork.label, 'Manual identity');
  assert.deepEqual(savedWork.tabs[0], { ...initial.workspaces[1].tabs[0] });
  assert.equal(savedWork.tabs[1].url, 'https://accounts.google.com/');
  assert.equal(savedWork.active, savedWork.tabs[1].id);
  assert.equal(savedWork.tabs[1].pinned, undefined);
  assert.deepEqual(google.webContents.requests, ['https://accounts.google.com/']);
  assert.equal(google.webContents.session, oldView.webContents.session);
  assert.equal(google.webContents.navigationHistory.canGoBack(), false);
  assert.equal(google.webContents.navigationHistory.canGoForward(), false);
  assert.equal(oldView.webContents.isDestroyed(), false);
  win.webContents.emit('before-mouse-event', {}, { type: 'mouseMove' });
  google.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'https://accounts.google.com/', false);
  google.webContents.emit('did-navigate', {}, 'https://accounts.google.com/');
  assert.equal(google.webContents.focusCount, 1);

  assert.equal(run('manage', true), true);
  failCommit = true;
  assert.equal(launch('chatgpt'), false);
  assert.equal(JSON.parse(getSavedRaw()).workspaces[1].active, savedWork.active);
  assert.deepEqual(tabViews, [oldView, google]);
  failCommit = false;
  assert.equal(launch('chatgpt'), true);
  assert.equal(visible.size, 0);
  assert.deepEqual(tabViews, [oldView, google]);
  const staged = JSON.parse(getSavedRaw()).workspaces[1];
  assert.equal(staged.active, staged.tabs[2].id);
  assert.equal(staged.tabs[2].url, 'https://chatgpt.com/');
  assert.equal(run('manage', false), true);
  const [chatgpt] = visible;
  assert.deepEqual(chatgpt.webContents.requests, ['https://chatgpt.com/']);
  assert.equal(chatgpt.webContents.session, oldView.webContents.session);
  assert.equal(chatgpt.webContents.focusCount, undefined);
  chatgpt.webContents.emit('did-navigate', {}, 'https://chatgpt.com/');
  assert.equal(chatgpt.webContents.focusCount, 1);
  assert.equal(google.webContents.focusCount, 1);
});

test('a loading provider tab gives up deferred focus after shell interaction, blur, or failure', async t => {
  function press(contents, key, modifiers = {}) {
    let prevented = false;
    contents.emit('before-input-event', { preventDefault: () => { prevented = true; } },
      { type: 'keyDown', key, ...modifiers });
    return prevented;
  }

  const interruptions = {
    'Ctrl+L from the pending view'({ win, page }) {
      assert.equal(press(page, 'l', { control: true }), true);
      assert.equal(win.webContents.focusCount, 1);
    },
    'mouse down in the shell'({ win }) {
      win.webContents.emit('before-mouse-event', {}, { type: 'mouseDown' });
    },
    'Tab in the shell'({ win }) {
      assert.equal(press(win.webContents, 'Tab'), false);
    },
    'typing in the shell'({ win }) {
      assert.equal(press(win.webContents, 'a'), false);
    },
    'manager reopening'({ run }) {
      assert.equal(run('manage', true), true);
      assert.equal(run('manage', false), true);
    },
    'window blur followed by focus'({ win }) {
      win.emit('blur');
      win.emit('focus');
    },
    'window no longer focused at commit'({ win }) {
      win.focused = false;
    },
    'a navigation failure followed by retry'({ run, page, url }) {
      page.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', url, false);
      assert.equal(run('get').workspaces[1].tabs.at(-1).error, null);
      page.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', url, true);
      assert.equal(run('get').workspaces[1].tabs.at(-1).error, 'navigation');
      assert.equal(run('reload'), true);
      assert.equal(page.requests.at(-1), url);
    },
    'stopping the load'({ run, page, url }) {
      assert.equal(run('stop'), true);
      page.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
    },
    'an aborted load followed by retry'({ run, page, url }) {
      page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', url, true);
      page.emit('did-stop-loading');
      assert.equal(run('get').workspaces[1].tabs.at(-1).error, 'navigation');
      assert.equal(run('reload'), true);
    },
  };

  for (const [name, interrupt] of Object.entries(interruptions)) {
    await t.test(name, async () => {
      const initial = exampleState();
      const { win, command, visible } = await startWithState(JSON.stringify(initial));
      const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
      assert.equal(run('openProvider', { workspaceId: initial.active, provider: 'google' }), true);
      const [{ webContents: page }] = visible;
      const url = 'https://accounts.google.com/';
      assert.deepEqual(page.requests, [url]);
      assert.equal(page.focusCount, undefined);
      interrupt({ win, run, page, url });
      page.emit('did-navigate', {}, url);
      assert.equal(run('get').workspaces[1].tabs.at(-1).error, null);
      assert.equal(page.focusCount, undefined);
    });
  }
});

test('Ctrl+L retains shell focus against native focus before the first provider commit', async () => {
  const initial = exampleState();
  const { win, command, visible } = await startWithState(JSON.stringify(initial));
  const shell = win.webContents;
  const run = (name, arg) => command({ sender: shell, senderFrame: shell.mainFrame }, name, arg);
  run('openProvider', { workspaceId: initial.active, provider: 'google' });
  const [{ webContents: page }] = visible;
  shell.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'l', control: true });
  assert.equal(shell.isFocused(), true);

  const redirected = 'https://accounts.google.com/signin';
  page.emit('did-redirect-navigation', { url: redirected, isMainFrame: true });
  page.focus(); // Chromium can focus the page before did-navigate, even while the view is hidden.
  page.emit('did-navigate', {}, redirected);
  page.emit('did-stop-loading');
  assert.equal(shell.isFocused(), true);

  const next = 'https://accounts.google.com/next';
  page.emit('did-start-navigation', { url: next, isMainFrame: true, isSameDocument: false });
  page.focus();
  page.emit('did-navigate', {}, next);
  page.emit('did-stop-loading');
  assert.equal(page.isFocused(), true);
});

test('blank popup titles use only the popup frame origin and identify unavailable origins', async () => {
  const initial = exampleState();
  const { visible } = await startWithState(JSON.stringify(initial));
  const [{ webContents: opener }] = visible;
  opener.url = 'https://opener.example.test/';
  opener.mainFrame = { origin: 'https://opener.example.test' };
  const title = origin => `OMNID | ${origin} | Work [${initial.active.slice(0, 8)}]`;
  const inherited = 'https://inherited.example.test:8443';
  const popup = deliverPopup(opener, { frameOrigin: inherited });
  assert.equal(popup.title, title(inherited));
  popup.webContents.emit('did-navigate', {}, 'https://redirect.example.test/private');
  assert.equal(popup.title, title('https://redirect.example.test'));
  popup.webContents.mainFrame.origin = 'http://other.example.test';
  popup.webContents.emit('did-navigate', {}, 'about:blank');
  assert.equal(popup.title, title('http://other.example.test'));
  popup.webContents.emit('did-navigate-in-page', {}, 'about:blank#section', true);
  assert.equal(popup.title, title('http://other.example.test'));
  popup.updatePageTitle('Untrusted website title');
  assert.equal(popup.title, title('http://other.example.test'));

  for (const frameOrigin of [undefined, 'null', 'file://', 'blob:https://example.test/id']) {
    const blank = deliverPopup(opener, {
      url: 'https://requested.example.test/', committedURL: 'about:blank', frameOrigin,
    });
    assert.equal(blank.title, title('Unknown origin'));
  }
});

test('popup titles use the committed origin and originating workspace across redirects and renames', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  work.label = 'Manual identity';
  const { win, command, visible } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [{ webContents: opener }] = visible;
  const requested = 'https://direct.example.test/path?code=private#fragment';
  const { action, overrideBrowserWindowOptions: options } = opener.open({ url: requested });
  assert.equal(action, 'allow');
  assert.equal(options.frame, true);
  assert.equal(options.titleBarStyle, 'default');
  assert.equal(options.webPreferences.session, opener.session);
  const marker = work.id.slice(0, 8);
  const checkTitle = (title, origin, workspace = 'Work') => {
    assert.match(title, /^OMNID\b/);
    assert.ok(title.includes(workspace));
    assert.ok(title.includes(marker));
    if (origin) assert.ok(title.includes(origin));
    else assert.doesNotMatch(title, /https?:\/\/|about:blank/);
    assert.doesNotMatch(title, /path|code=|private|fragment|Manual identity|[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u);
  };
  checkTitle(options.title);
  assert.equal(options.title, `OMNID | Unknown origin | Work [${marker}]`);
  const pending = deliverPopup(opener, { url: requested });
  checkTitle(pending.title);
  pending.webContents.emit('did-navigate', {}, requested);
  checkTitle(pending.title, 'https://direct.example.test');
  const direct = deliverPopup(opener, { url: requested, committedURL: requested });
  checkTitle(direct.title, 'https://direct.example.test');
  const blank = deliverPopup(direct.webContents, { committedURL: 'about:blank' });
  checkTitle(blank.title);
  assert.equal(blank.webContents.session, opener.session);
  assert.equal(blank.webContents.open({ url: 'file:///synthetic' }).action, 'deny');
  assert.equal(blank.webContents.open({ url: 'https://example.test/' }).overrideBrowserWindowOptions.webPreferences.session,
    opener.session);
  const event = { preventDefault() { this.prevented = true; } };
  blank.webContents.emit('will-navigate', event, 'data:text/plain,synthetic');
  assert.equal(event.prevented, true);
  event.prevented = false;
  blank.webContents.emit('will-redirect', event, 'file:///synthetic');
  assert.equal(event.prevented, true);
  const mismatched = deliverPopup(opener, { partition: {} });
  assert.equal(mismatched.isDestroyed(), true);
  assert.throws(() => command({
    sender: blank.webContents, senderFrame: win.webContents.mainFrame,
  }, 'openProvider', { workspaceId: work.id, provider: 'google' }), /Unauthorized/);

  const redirected = 'https://redirect.example.test:8443/path?code=private#fragment';
  const neutral = blank.title;
  blank.webContents.emit('did-redirect-navigation', { isMainFrame: true, url: redirected });
  blank.webContents.emit('did-navigate-in-page', {}, redirected, false);
  assert.equal(blank.title, neutral);
  blank.webContents.emit('did-navigate', {}, redirected);
  checkTitle(blank.title, 'https://redirect.example.test:8443');
  direct.updatePageTitle('Untrusted website title');
  checkTitle(direct.title, 'https://direct.example.test');

  assert.equal(run('workspace', personal.id), true);
  checkTitle(blank.title, 'https://redirect.example.test:8443');
  assert.equal(run('updateWorkspace', {
    id: work.id, color: work.color, name: 'Renamed\n\u202e\u2067\u2028 Team', label: work.label,
  }), true);
  checkTitle(blank.title, 'https://redirect.example.test:8443', 'Renamed Team');
  checkTitle(direct.title, 'https://direct.example.test', 'Renamed Team');
  blank.webContents.emit('did-navigate', {}, 'about:blank');
  checkTitle(blank.title, undefined, 'Renamed Team');
});

test('invalid state startup leaves the original untouched and shows native recovery instructions', async () => {
  for (const raw of ['{broken synthetic JSON', '{"workspaces":[]}']) {
    const startup = await startWithState(raw);
    assert.deepEqual(startup.writes, []);
    assert.equal(startup.quit, true);
    assert.equal(startup.win, undefined);
    assert.match(startup.error, /workspaces\.json/);
    assert.match(startup.error, /repair|move/i);
    assert.match(startup.error, /private/i);
    assert.doesNotMatch(startup.error, /broken synthetic JSON/);
  }
});

test('Ctrl+L focuses the shell only from the shell and the currently visible tab', async () => {
  const state = exampleState();
  const { win, visible, command } = await startWithState(JSON.stringify(state));
  const [first] = visible;
  const { webContents: popup } = deliverPopup(first.webContents);
  const { webContents: nested } = deliverPopup(popup);
  assert.equal(nested.open({ url: 'https://example.test/' }).action, 'allow');
  assert.equal(nested.open({ url: 'file:///synthetic' }).action, 'deny');
  command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, 'workspace', state.workspaces[0].id);
  const [current] = visible;
  assert.notEqual(current, first);

  let focusRequests = 0;
  win.webContents.on('focus-address', () => { focusRequests++; });
  function ctrlL(contents) {
    let prevented = false;
    contents.emit('before-input-event', { preventDefault: () => { prevented = true; } },
      { type: 'keyDown', control: true, key: 'l' });
    return prevented;
  }
  assert.deepEqual([popup, nested, first.webContents].map(ctrlL), [false, false, false]);
  assert.equal(focusRequests, 0);
  assert.deepEqual([current.webContents, win.webContents].map(ctrlL), [true, true]);
  assert.equal(focusRequests, 2);
});

test('restore rejects broken references, IDs and shapes before any partition is used', () => {
  const changes = [
    state => { state.active = 'absent'; },
    state => { state.workspaces[0].tabs = []; },
    state => { state.workspaces[0].active = state.workspaces[1].active; },
    state => { state.workspaces[0].tabs[0].title = null; },
    state => { state.workspaces[0].id = '../synthetic'; },
    state => { state.workspaces[0].tabs[0].url = { href: 'https://example.test' }; },
    state => { state.workspaces[0].tabs[0].id = state.workspaces[0].id; },
    state => {
      const duplicate = state.workspaces[1].active.toUpperCase();
      state.workspaces[0].tabs[0].id = duplicate;
      state.workspaces[0].active = duplicate;
    },
  ];

  for (const change of changes) {
    const state = exampleState();
    change(state);
    assert.equal(restore(state), null);
  }
  for (const malformed of [null, [], {}, { workspaces: [null] }, { active: '', workspaces: [] }]) {
    assert.equal(restore(malformed), null);
  }
});

test('commands validate types and restrict tab IDs to the active workspace', () => {
  const state = exampleState();
  const [personal, work] = state.workspaces;
  for (const command of ['select', 'close']) {
    assert.equal(canRun(state, command, work.active), true);
    assert.equal(canRun(state, command, personal.active), false);
    assert.equal(canRun(state, command, [work.active]), false);
  }
  assert.equal(canRun(state, 'workspace', personal.id), true);
  assert.equal(canRun(state, 'workspace', personal.active), false);
  assert.equal(canRun(state, 'create', '  Focus  '), true);
  assert.equal(canRun(state, 'create', ' '.repeat(20)), false);
  assert.equal(canRun(state, 'create', 'a'.repeat(41)), false);
  assert.equal(canRun(state, 'navigate', 'a'.repeat(8192)), false);
  assert.equal(canRun(state, 'navigate', { url: 'https://example.test' }), false);
  assert.equal(canRun(state, 'get'), true);
  assert.equal(canRun(state, 'back', 'unexpected'), false);
  assert.equal(canRun(state, 'unknown', work.active), false);
});

test('workspace lifecycle commands restrict availability and tab ownership', () => {
  const state = exampleState();
  const [personal, work] = state.workspaces;
  const move = { id: work.active, workspaceId: personal.id };
  assert.equal(canRun(state, 'archiveWorkspace', work.id), true);
  assert.equal(canRun(state, 'moveToWorkspace', move), true);
  assert.equal(canRun(state, 'moveToWorkspace', { ...move, id: personal.active }), false);
  assert.equal(canRun(state, 'moveToWorkspace', { ...move, workspaceId: work.id }), false);
  assert.equal(canRun(state, 'updateWorkspace', { id: work.id, name: 'Focus', color: 'teal' }), true);
  assert.equal(canRun(state, 'updateWorkspace',
    { id: work.id, name: 'Focus', color: 'teal', label: 'a'.repeat(81) }), false);
  assert.equal(canRun(state, 'updateWorkspace', { id: work.id, name: 'Focus', color: 'invalid' }), false);
  assert.equal(canRun(state, 'manage', true), true);
  assert.equal(canRun(state, 'manage', 'true'), false);

  personal.archived = true;
  assert.equal(canRun(state, 'workspace', personal.id), false);
  assert.equal(canRun(state, 'archiveWorkspace', work.id), false);
  assert.equal(canRun(state, 'deleteWorkspace', work.id), false);
  assert.equal(canRun(state, 'moveToWorkspace', move), false);
  assert.equal(canRun(state, 'restoreWorkspace', personal.id), true);
  personal.deleting = true;
  assert.equal(canRun(state, 'restoreWorkspace', personal.id), false);
  assert.equal(canRun(state, 'deleteWorkspace', personal.id), true);
});

test('restoration migrates legacy colors and keeps pending deletion unavailable', () => {
  const state = exampleState();
  for (const workspace of state.workspaces) {
    delete workspace.color;
    delete workspace.archived;
    delete workspace.deleting;
  }
  const migrated = restore(state);
  assert.deepEqual(migrated.workspaces.map(({ color, archived, deleting }) => [color, archived, deleting]),
    [['rose', false, false], ['violet', false, false]]);
  const [personal, work] = migrated.workspaces;
  Object.assign(work, { color: 'lime', label: 'Work nickname', deleting: true });
  const saved = snapshot(migrated);
  const recovered = restore(saved);
  assert.equal(recovered.active, personal.id);
  assert.deepEqual(recovered.workspaces[1],
    { ...work, archived: true });
});

test('the manager detaches pages while IPC remains usable and moves reopen in the destination', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  const { win, command, visible, getSavedRaw, partitions } = await startWithState(JSON.stringify(initial));
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  const run = (name, arg) => command(event, name, arg);
  const [source] = visible;
  const target = 'https://example.test/reports?secret-query#secret-fragment';
  source.webContents.emit('did-navigate', {}, target);
  assert.equal(run('pin', work.active), true);
  assert.equal(run('manage', true), true);
  assert.equal(visible.size, 0);
  win.webContents.emit('before-input-event', { preventDefault: assert.fail },
    { type: 'keyDown', control: true, key: 'w' });
  assert.equal(run('moveToWorkspace', { id: work.active, workspaceId: personal.id }), true);
  assert.equal(visible.size, 0);
  assert.equal(source.webContents.isDestroyed(), true);
  const state = run('get');
  assert.equal(state.active, personal.id);
  const moved = state.workspaces[0].tabs.at(-1);
  assert.notEqual(moved.id, work.active);
  assert.equal(moved.url, 'https://example.test/reports');
  assert.equal(moved.pinned, undefined);
  assert.equal(state.workspaces[1].tabs[0].url, 'about:blank');
  assert.equal(run('manage', false), true);
  const [destination] = visible;
  assert.equal(destination.webContents.requests.at(-1), moved.url);
  assert.equal(destination.webContents.session, partitions.get('persist:workspace-' + personal.id));
  assert.equal(destination.webContents.navigationHistory.canGoBack(), false);
  assert.doesNotMatch(getSavedRaw(), /secret|managing/);
});

test('deletion waits for owned contents, persists a failed cleanup and retries the same partition', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  let response = 0;
  let failCleanup = true;
  const { win, command, visible, cleanup, getSavedRaw } = await startWithState(JSON.stringify(initial), {
    confirm: async (owner, options) => {
      assert.equal(owner, win);
      assert.deepEqual(options.buttons, ['Cancel', 'Delete']);
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      return { response };
    },
    clearData: () => { if (failCleanup) throw new Error('synthetic cleanup failure'); },
  });
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [detached] = visible;
  const { webContents: popup } = deliverPopup(detached.webContents);
  const { webContents: nested } = deliverPopup(popup);
  const closeNested = nested.close.bind(nested);
  nested.close = () => {};
  assert.equal(run('workspace', personal.id), true);
  assert.equal(await run('deleteWorkspace', work.id), false);
  assert.equal(detached.webContents.isDestroyed(), false);
  response = 1;
  const deletion = run('deleteWorkspace', work.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cleanup, []);
  assert.equal(run('workspace', work.id), false);
  assert.equal(run('restoreWorkspace', work.id), false);
  assert.equal(await run('deleteWorkspace', work.id), false);
  assert.equal(JSON.parse(getSavedRaw()).workspaces[1].deleting, true);
  assert.equal(detached.webContents.isDestroyed(), true);
  assert.equal(popup.isDestroyed(), true);
  assert.equal(nested.open({ url: 'https://example.test/' }).action, 'deny');
  const { webContents: late } = deliverPopup(nested);
  assert.equal(late.isDestroyed(), true);
  closeNested();
  assert.equal(await deletion, false);
  assert.equal(run('get').workspaces[1].archived, true);
  failCleanup = false;
  assert.equal(await run('deleteWorkspace', work.id), true);
  assert.deepEqual(cleanup, ['data', 'data', 'auth', 'connections'].map(kind =>
    [kind, 'persist:workspace-' + work.id]));
  assert.deepEqual(JSON.parse(getSavedRaw()).workspaces.map(workspace => workspace.id), [personal.id]);
});

test('failed workspace changes leave live and saved state intact through an unrelated save', async t => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  const changes = [
    ['updateWorkspace', { id: work.id, name: 'Focus', color: 'teal' }],
    ['restoreWorkspace', personal.id],
    ['create', 'Focus'],
    ['workspace', personal.id],
    ['moveToWorkspace', { id: work.active, workspaceId: personal.id }],
  ];
  for (const [name, arg] of changes) {
    await t.test(name, async () => {
      const fixture = structuredClone(initial);
      fixture.workspaces[1].label = 'Original label';
      fixture.workspaces[0].archived = name === 'restoreWorkspace';
      let failCommit = false;
      const { win, command, visible, getSavedRaw, partitions } = await startWithState(JSON.stringify(fixture), {
        beforeCommit() {
          if (failCommit) throw new Error('synthetic commit failure');
        },
      });
      const run = (action, value) =>
        command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, action, value);
      const before = structuredClone(run('get'));
      const raw = getSavedRaw();
      const [source] = visible;

      failCommit = true;
      assert.equal(run(name, arg), false);
      assert.equal(getSavedRaw(), raw);
      assert.deepEqual(run('get'), before);
      assert.deepEqual([...visible], [source]);
      assert.equal(source.webContents.isDestroyed(), false);
      assert.deepEqual([...partitions.keys()], ['persist:workspace-' + work.id]);

      failCommit = false;
      assert.equal(run('searchEngine', 'bing'), true);
      const expected = { ...before, searchEngine: 'bing' };
      assert.deepEqual(JSON.parse(getSavedRaw()), snapshot(expected));
      assert.equal(run(name, arg), true);
    });
  }
});

test('deletion distinguishes a failed pending write from cancel and retries a failed final write', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  let response = 0;
  let failAt;
  const { win, command, visible, cleanup, getSavedRaw } = await startWithState(JSON.stringify(initial), {
    confirm: async () => ({ response }),
    beforeCommit(next) {
      const target = next.workspaces.find(candidate => candidate.id === work.id);
      const phase = !target ? 'final' : target.deleting ? 'pending' : 'ordinary';
      if (phase === failAt) throw new Error('synthetic private path');
    },
  });
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [source] = visible;
  const raw = getSavedRaw();
  failAt = 'pending';
  assert.equal(await run('deleteWorkspace', work.id), false);
  response = 1;
  await assert.rejects(run('deleteWorkspace', work.id), { message: 'Unable to delete workspace.' });
  assert.equal(getSavedRaw(), raw);
  assert.deepEqual(snapshot(run('get')), JSON.parse(raw));
  assert.deepEqual([...visible], [source]);
  assert.equal(source.webContents.isDestroyed(), false);
  assert.deepEqual(cleanup, []);

  failAt = 'final';
  assert.equal(await run('deleteWorkspace', work.id), false);
  assert.equal(source.webContents.isDestroyed(), true);
  const pending = JSON.parse(getSavedRaw());
  assert.equal(pending.active, personal.id);
  assert.equal(pending.workspaces[1].id, work.id);
  assert.equal(pending.workspaces[1].deleting, true);
  assert.deepEqual(snapshot(run('get')), pending);
  assert.equal(run('restoreWorkspace', work.id), false);

  failAt = undefined;
  assert.equal(await run('deleteWorkspace', work.id), true);
  assert.deepEqual(JSON.parse(getSavedRaw()).workspaces.map(workspace => workspace.id), [personal.id]);
  assert.deepEqual(cleanup, ['data', 'auth', 'connections', 'data', 'auth', 'connections'].map(kind =>
    [kind, 'persist:workspace-' + work.id]));
});

test('manager toggles publish without attempting to save unrelated page state', async () => {
  const { win, command, visible, writes } = await startWithState(JSON.stringify(exampleState()));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [view] = visible;
  const url = 'https://example.test/retry';
  run('navigate', url);
  view.webContents.emit('did-fail-load', {}, -102, 'synthetic load failure', url, true);
  const writeCount = writes.length;
  assert.equal(run('manage', true), true);
  assert.equal(visible.size, 0);
  assert.equal(run('manage', false), true);
  assert.deepEqual([...visible], [view]);
  assert.equal(writes.length, writeCount);
});

test('archive preserves the target session and tab selection and disables stale menu actions', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  const { win, command, visible, getMenu, cleanup, partitions } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [view] = visible;
  view.webContents.emit('did-navigate', {}, 'https://example.test/account/%6cogin/private?code=secret');
  const { webContents: popup } = deliverPopup(view.webContents);
  run('tabMenu', work.active);
  const destination = getMenu().find(item => item.label === 'Move to workspace').submenu[0];
  assert.equal(await run('archiveWorkspace', personal.id), true);
  destination.click();
  assert.equal(run('get').active, work.id);
  assert.equal(run('get').workspaces[1].active, work.active);
  assert.equal(run('restoreWorkspace', personal.id), true);

  assert.equal(await run('archiveWorkspace', work.id), true);
  assert.equal(run('get').active, personal.id);
  assert.equal(view.webContents.isDestroyed(), true);
  assert.equal(popup.isDestroyed(), true);
  assert.deepEqual(cleanup, []);
  assert.equal(run('restoreWorkspace', work.id), true);
  assert.equal(run('workspace', work.id), true);
  const [reopened] = visible;
  assert.notEqual(reopened, view);
  assert.equal(reopened.webContents.session, partitions.get('persist:workspace-' + work.id));
  assert.equal(run('get').workspaces[1].active, work.active);
  destination.click();
  const moved = run('get').workspaces[0].tabs.at(-1);
  assert.equal(moved.url, 'https://example.test/');
  assert.equal(run('get').active, personal.id);
});

test('deletion rechecks the last usable workspace after native confirmation', async () => {
  const initial = exampleState();
  const [personal, work] = initial.workspaces;
  let respond;
  const { win, command, cleanup, getSavedRaw } = await startWithState(JSON.stringify(initial), {
    confirm: () => new Promise(resolve => { respond = resolve; }),
  });
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const deletion = run('deleteWorkspace', work.id);
  assert.equal(await run('archiveWorkspace', personal.id), true);
  respond({ response: 1 });
  assert.equal(await deletion, false);
  assert.equal(JSON.parse(getSavedRaw()).workspaces[1].deleting, false);
  assert.deepEqual(cleanup, []);
});

test('a same-profile secondary process cannot read state or open partitions', async () => {
  const raw = JSON.stringify(exampleState());
  const secondary = await startWithState(raw, { locked: true });
  assert.equal(secondary.quit, true);
  assert.equal(secondary.win, undefined);
  assert.equal(secondary.lockRequests, 1);
  assert.deepEqual(secondary.writes, []);
  assert.equal(secondary.partitions.size, 0);

  const launcher = await startWithState(raw, { alreadyOwnsLock: true });
  assert.equal(launcher.lockRequests, 0);
  assert.ok(launcher.win);
});

test('tab commands keep pinned tabs together and operate only in the active workspace', async () => {
  const initial = exampleState();
  const { win, command } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const work = () => run('get').workspaces[1];
  const original = work().active;
  run('tab');
  const other = work().active;
  assert.equal(run('pin', other), true);
  assert.deepEqual(work().tabs.map(tab => tab.id), [other, original]);
  assert.equal(run('move', { id: other, toIndex: 1 }), false);
  assert.equal(run('duplicate', initial.workspaces[0].active), false);
  assert.equal(run('duplicate', other), true);
  const duplicate = work().active;
  assert.notEqual(duplicate, other);
  assert.ok(!work().tabs[1].pinned);
  assert.deepEqual(work().tabs.map(tab => tab.id), [other, duplicate, original]);
  assert.equal(run('move', { id: duplicate, toIndex: 2 }), true);
  assert.deepEqual(work().tabs.map(tab => tab.id), [other, original, duplicate]);
  assert.equal(work().active, duplicate);
});

test('a failed metadata commit leaves the current tab, order, live views and preference intact', async () => {
  const initial = exampleState();
  const work = initial.workspaces[1];
  work.tabs.push(newTab());
  let fail = false;
  const { win, command, visible, tabViews, getSavedRaw } = await startWithState(JSON.stringify(initial), {
    beforeCommit() { if (fail) throw new Error('simulated transaction failure'); },
  });
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const before = structuredClone(run('get'));
  const raw = getSavedRaw();
  const [attached] = visible;
  fail = true;
  for (const [name, arg] of [
    ['tab'], ['select', work.tabs[1].id], ['duplicate', work.active], ['pin', work.active],
    ['move', { id: work.active, toIndex: 1 }], ['close', work.active], ['searchEngine', 'bing'],
  ]) {
    assert.equal(run(name, arg), false, name);
    assert.deepEqual(run('get'), before);
    assert.deepEqual([...visible], [attached]);
    assert.deepEqual(tabViews, [attached]);
    assert.equal(attached.webContents.isDestroyed(), false);
    assert.equal(getSavedRaw(), raw);
  }
  fail = false;
  assert.equal(run('searchEngine', 'bing'), true);
  assert.deepEqual(JSON.parse(getSavedRaw()), snapshot({ ...initial, searchEngine: 'bing' }));
});

test('an unwritable profile keeps shortcut focus and leaves the exit marker dirty', async () => {
  const { app, lifecycle, win, visible } = await startWithState(JSON.stringify(exampleState()), {
    beforeCommit() { throw Error('read-only fixture'); },
  });
  const [{ webContents: page }] = visible;
  page.focus();
  page.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 't', control: true });
  assert.equal(page.isFocused(), true);
  page.emit('did-navigate', {}, 'https://example.test/');
  app.emit('will-quit');
  assert.deepEqual(lifecycle, [false]);
});

for (const { persistent, saveTab } of [
  { persistent: false, saveTab: false },
  { persistent: false, saveTab: true },
  { persistent: true, saveTab: true },
]) {
  test(`shutdown retries window-only writes after ${persistent ? 'persistent' : 'transient'} failure (tab save: ${saveTab})`, async () => {
    const attempts = [];
    const { app, lifecycle, win, command, writes, errors, getSavedRaw } = await startWithState(JSON.stringify(exampleState()), {
      beforeWindowCommit(bounds) {
        attempts.push(bounds);
        if (persistent || attempts.length === 1) throw Error('window write fixture');
      },
    });
    const bounds = { ...win.getNormalBounds(), maximized: false };
    win.emit('close');
    win.emit('closed');
    if (saveTab) {
      assert.equal(command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, 'tab'), true);
      assert.equal(JSON.parse(getSavedRaw()).workspaces[1].tabs.length, 2);
    }
    app.emit('will-quit');
    assert.deepEqual(attempts, [bounds, bounds]);
    assert.deepEqual(lifecycle, persistent ? [false] : [bounds, true]);
    assert.equal(writes.length, Number(saveTab));
    assert.equal(errors.length, 1);
  });
}

for (const revert of [false, true]) {
  test(`shutdown ${revert ? 'discards' : 'replaces'} pending window bounds after a newer placement`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const windowState = { x: 40, y: 50, width: 880, height: 600, maximized: false };
    const attempts = [];
    let fail = true;
    const { app, lifecycle, win, writes, errors } = await startWithState(undefined, {
      windowState,
      beforeWindowCommit(bounds) {
        attempts.push(bounds);
        if (fail) throw Error('window write fixture');
      },
    });
    const first = { ...win.getNormalBounds(), maximized: false };
    win.emit('move');
    t.mock.timers.tick(200);
    const current = { ...windowState, x: windowState.x + (revert ? 2 : 40) };
    win.getNormalBounds = () => current;
    win.emit('move');
    t.mock.timers.tick(200);
    fail = false;
    win.emit('closed');
    app.emit('will-quit');
    assert.deepEqual(attempts, revert ? [first] : [first, current, current]);
    assert.deepEqual(lifecycle, revert ? [true] : [current, true]);
    assert.equal(writes.length, 0);
    assert.equal(errors.length, 1);
  });
}

test('a crashed page stays paused until retry and keeps its own partition', async () => {
  const initial = exampleState();
  initial.workspaces[1].tabs[0].url = 'https://example.test/';
  const { win, command, visible, getSavedRaw } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [view] = visible;
  const page = view.webContents;
  page.emit('did-navigate', {}, 'https://example.test/invite/private?code=synthetic');
  page.emit('render-process-gone', {}, { reason: 'crashed' });
  page.emit('did-stop-loading');
  const tab = run('get').workspaces[1].tabs[0];
  assert.equal(tab.error, 'crashed');
  assert.equal(tab.loading, false);
  assert.equal(page.requests.length, 1);
  assert.doesNotMatch(getSavedRaw(), /private|synthetic|crashed/);
  assert.equal(run('reload'), true);
  const [retry] = visible;
  assert.equal(retry.webContents.session, page.session);
  assert.equal(retry.webContents.requests.at(-1), 'https://example.test/');
  retry.webContents.emit('did-navigate', {}, 'https://example.test/');
  assert.equal(tab.error, null);
  assert.equal(retry.getVisible(), true);
});

test('unclean startup pauses the selected site and restores reachable window bounds', async () => {
  const initial = exampleState();
  const work = initial.workspaces[1];
  work.tabs[0].url = 'https://example.test/';
  work.tabs.push({ ...newTab(), url: 'https://background.test/' });
  const { app, lifecycle, win, command, visible, tabViews } = await startWithState(JSON.stringify(initial), {
    unclean: true, windowState: { x: -3300, y: 3000, width: 900, height: 620, maximized: true },
  });
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  assert.deepEqual([win.options.x, win.options.y, win.options.width, win.options.height], [0, 148, 900, 620]);
  assert.equal(win.isMaximized(), true);
  assert.equal(tabViews.length, 1);
  const [view] = visible;
  assert.deepEqual(view.webContents.requests, []);
  assert.equal(run('get').workspaces[1].tabs[0].error, 'interrupted');
  assert.equal(run('reload'), true);
  assert.deepEqual(view.webContents.requests, ['https://example.test/']);
  win.emit('close');
  app.emit('will-quit');
  assert.deepEqual(lifecycle, [{ x: 20, y: 30, width: 880, height: 600, maximized: true }, true]);
});

test('a failed load cannot replace the last successful address in an unrelated commit', async () => {
  const { win, command, visible, getSavedRaw } = await startWithState(JSON.stringify(exampleState()));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [{ webContents: page }] = visible;
  page.emit('did-navigate', {}, 'https://good.test/');
  const url = 'https://failed.test/callback?code=synthetic';
  run('navigate', url);
  page.emit('did-fail-load', {}, -102, 'fixture', url, true);
  const tab = run('get').workspaces[1].tabs[0];
  assert.equal(run('pin', tab.id), true);
  assert.equal(run('searchEngine', 'bing'), true);
  assert.equal(tab.url, url);
  assert.equal(JSON.parse(getSavedRaw()).workspaces[1].tabs[0].url, 'https://good.test/');
  assert.doesNotMatch(getSavedRaw(), /failed|synthetic/);
  run('reload');
  page.emit('did-navigate', {}, url);
  assert.equal(JSON.parse(getSavedRaw()).workspaces[1].tabs[0].url, 'https://failed.test/');
});

for (const action of ['duplicate', 'moveToWorkspace']) {
  test(`a failed source address stays out of restore metadata after ${action} until success`, async () => {
    const initial = exampleState();
    const [personal, work] = initial.workspaces;
    const { win, command, visible, getSavedRaw } = await startWithState(JSON.stringify(initial));
    const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
    const [source] = visible;
    const good = 'https://good.test/';
    const failed = 'https://failed.test/';
    source.webContents.emit('did-navigate', {}, good);
    assert.equal(run('navigate', failed), true);
    source.webContents.emit('did-fail-load', {}, -102, 'fixture', failed, true);

    const moving = action === 'moveToWorkspace';
    const restoreURL = moving ? 'about:blank' : good;
    assert.equal(run(action, moving ? { id: work.active, workspaceId: personal.id } : work.active), true);
    const [destination] = visible;
    const destinationId = JSON.parse(getSavedRaw()).active;
    const saved = () => JSON.parse(getSavedRaw()).workspaces.find(workspace => workspace.id === destinationId);
    const copiedURL = () => saved().tabs.find(tab => tab.id === saved().active).url;
    const page = destination.webContents;
    assert.notEqual(destination, source);
    assert.equal(source.webContents.isDestroyed(), moving);
    assert.equal(page.requests.at(-1), failed);
    assert.equal(copiedURL(), restoreURL);
    const restarted = await startWithState(getSavedRaw());
    assert.equal([...restarted.visible][0].webContents.requests.at(-1), restoreURL);

    // The first successful commit can match the destination's initial live address exactly.
    page.emit('did-navigate', {}, failed);
    assert.equal(copiedURL(), failed);
    if (!moving) assert.equal(saved().tabs.find(tab => tab.id === work.active).url, good);
  });
}

test('repeated failure in a duplicated tab preserves the inherited successful address', async () => {
  const { win, command, visible, getSavedRaw } = await startWithState(JSON.stringify(exampleState()));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [{ webContents: source }] = visible;
  const good = 'https://good.test/';
  const failed = 'https://failed.test/';
  source.emit('did-navigate', {}, good);
  run('navigate', failed);
  source.emit('did-fail-load', {}, -102, 'fixture', failed, true);
  const sourceId = run('get').workspaces[1].active;
  assert.equal(run('duplicate', sourceId), true);
  const [{ webContents: page }] = visible;
  page.emit('did-fail-load', {}, -102, 'fixture', failed, true);
  assert.equal(run('reload'), true);
  page.emit('did-fail-load', {}, -102, 'fixture', failed, true);
  assert.equal(run('searchEngine', 'bing'), true);
  assert.deepEqual(JSON.parse(getSavedRaw()).workspaces[1].tabs.map(tab => tab.url), [good, good]);
});

test('the attached page stays behind the shell on blank and failure, and reload retries the failed URL', async () => {
  const initial = exampleState();
  const { win, command, visible } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const active = () => run('get').workspaces[1].tabs[0];
  const [view] = visible;
  const contents = view.webContents;
  const target = 'http://localhost:9300/retry';
  assert.equal(view.visible, false);
  assert.deepEqual(view.bounds, { x: 68, y: 98, width: 1212, height: 722 });
  run('navigate', target);
  assert.equal(active().loading, true);
  contents.emit('did-fail-load', {}, -102, 'synthetic subframe error', target, false);
  assert.equal(active().error, null);
  contents.emit('did-fail-load', {}, -102, 'synthetic private detail', target, true);
  assert.equal(active().loading, false);
  assert.ok(active().error);
  assert.doesNotMatch(active().error, /synthetic|localhost/);
  assert.equal(active().url, target);
  assert.equal(view.visible, false);
  assert.equal(run('reload'), true);
  assert.equal(contents.requests.at(-1), target);
  assert.equal(active().error, null);
  run('stop');
  assert.equal(contents.stopped, true);
  contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', target, true);
  contents.emit('did-fail-load', {}, -102, 'late failure', target, true);
  contents.emit('did-stop-loading');
  assert.equal(active().loading, false);
  assert.equal(active().error, 'navigation');
  run('navigate', target);
  contents.url = target;
  contents.navigationHistory.canGoBack = () => true;
  contents.emit('did-navigate', {}, target);
  contents.emit('did-stop-loading');
  assert.equal(active().canGoBack, true);
  assert.equal(active().canGoForward, false);
  assert.equal(active().url, target);
  assert.equal(view.visible, true);
});

test('a successful retry saves the page for immediate restore', async () => {
  const initial = exampleState();
  const { win, command, visible, getSavedRaw } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [view] = visible;
  const contents = view.webContents;
  const origin = 'http://127.0.0.1:8090/';
  const target = origin + 'recovered';
  contents.url = 'about:blank';
  contents.emit('did-navigate', {}, contents.url);
  contents.emit('did-stop-loading');

  run('navigate', target);
  contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', target, true);
  contents.emit('did-stop-loading');
  assert.equal(JSON.parse(getSavedRaw()).workspaces[1].tabs[0].url, 'about:blank');
  assert.equal(run('reload'), true);
  assert.equal(contents.requests.at(-1), target);

  contents.url = target;
  contents.emit('did-navigate', {}, target);
  const savedRaw = getSavedRaw();
  assert.equal(JSON.parse(savedRaw).workspaces[1].tabs[0].url, origin);
  const restarted = await startWithState(savedRaw);
  const [restoredView] = restarted.visible;
  assert.equal(restoredView.webContents.requests.at(-1), origin);
});

test('a late blank commit keeps the newer navigation eligible to report a certificate error', async () => {
  const { win, command, visible } = await startWithState(JSON.stringify(exampleState()));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const active = () => run('get').workspaces[1].tabs[0];
  const [view] = visible;
  const contents = view.webContents;
  const target = 'https://127.0.0.1:8090/';
  assert.equal(contents.requests.at(-1), 'about:blank');
  run('navigate', target);
  contents.url = 'about:blank';
  contents.emit('did-navigate', {}, contents.url);
  contents.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', target, true);
  assert.equal(active().error, 'certificate');
  contents.emit('did-stop-loading');
  assert.equal(active().error, 'certificate');
  assert.equal(active().url, target);
  assert.equal(active().loading, false);
  assert.equal(view.visible, false);
});

test('search and pin metadata survive restore without persisting live navigation state', () => {
  const state = exampleState();
  delete state.searchEngine;
  assert.equal(restore(state).searchEngine, 'google');
  state.searchEngine = 'bing';
  const tab = state.workspaces[1].tabs[0];
  Object.assign(tab, { pinned: true, loading: true, error: 'fixture', canGoBack: true, canGoForward: true });
  const saved = snapshot(state);
  assert.equal(saved.searchEngine, 'bing');
  assert.deepEqual(saved.workspaces[1].tabs[0], { id: tab.id, url: 'about:blank', title: 'New tab', pinned: true });
  assert.deepEqual(restore(saved), saved);
  assert.equal(canRun(state, 'searchEngine', 'duckduckgo'), true);
  assert.equal(canRun(state, 'searchEngine', 'constructor'), false);
  assert.equal(address('synthetic query', 'duckduckgo'), 'https://duckduckgo.com/?q=synthetic%20query');
  assert.equal(address('synthetic query', 'bing'), 'https://www.bing.com/search?q=synthetic%20query');
});

test('native tab menu actions recheck the workspace and target at click time', async () => {
  const initial = exampleState();
  const { win, command, getMenu } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const [personal, work] = initial.workspaces;
  assert.equal(run('tabMenu', personal.active), false);
  assert.equal(run('tabMenu', work.active), true);
  const menu = getMenu();
  const action = label => menu.find(item => item.label === label);
  assert.equal(action('Move left').enabled, false);
  assert.equal(action('Move right').enabled, false);
  run('workspace', personal.id);
  action('Duplicate tab').click();
  assert.equal(run('get').workspaces[1].tabs.length, 1);
  run('workspace', work.id);
  action('Pin tab').click();
  assert.equal(run('get').workspaces[1].tabs[0].pinned, true);
  run('close', work.active);
  action('Duplicate tab').click();
  assert.equal(run('get').workspaces[1].tabs.length, 1);
  assert.notEqual(run('get').workspaces[1].active, work.active);
});

test('desktop shortcuts focus new tabs, cycle the active workspace and zoom only the page', async () => {
  const initial = exampleState();
  const { win, visible, command } = await startWithState(JSON.stringify(initial));
  const run = (name, arg) => command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, name, arg);
  const shell = win.webContents;
  const [first] = visible;
  let focusRequests = 0;
  const settingsRequests = [];
  shell.on('focus-address', () => { focusRequests++; });
  shell.on('settings-open', (...args) => settingsRequests.push(args));
  function press(contents, key, modifiers = {}) {
    let prevented = false;
    contents.emit('before-input-event', { preventDefault: () => { prevented = true; } },
      { type: 'keyDown', key, ...modifiers });
    return prevented;
  }
  assert.equal(press(shell, ',', { control: true }), true);
  assert.equal(press(first.webContents, ',', { control: true }), true);
  assert.equal(press(shell, ','), false);
  for (const modifiers of [{ alt: true }, { shift: true }, { meta: true }, { isComposing: true }]) {
    assert.equal(press(shell, ',', { control: true, ...modifiers }), false);
  }
  assert.equal(press(shell, ',', { control: true, isAutoRepeat: true }), true);
  assert.equal(run('manage', true), true);
  assert.equal(press(shell, ',', { control: true }), false);
  assert.equal(run('manage', false), true);
  assert.equal(press(first.webContents, 't', { control: true }), true);
  assert.equal(focusRequests, 1);
  assert.equal(press(first.webContents, 'w', { control: true }), false);
  assert.equal(press(first.webContents, ',', { control: true }), false);
  assert.deepEqual(settingsRequests, [[], []]);
  assert.equal(run('get').workspaces[1].tabs.length, 2);
  assert.equal(press(shell, 'Tab', { control: true }), true);
  assert.equal(run('get').workspaces[1].active, initial.workspaces[1].active);
  run('navigate', 'http://localhost:9300/zoom');
  first.webContents.emit('did-navigate', {}, 'http://localhost:9300/zoom');
  assert.equal(press(shell, '+', { control: true, shift: true }), true);
  assert.equal(first.webContents.getZoomLevel(), 1);
  assert.equal(shell.getZoomLevel(), 0);
  assert.equal(press(first.webContents, 'F11'), true);
  assert.equal(win.isFullScreen(), true);
});
