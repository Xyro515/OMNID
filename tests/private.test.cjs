const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openPrivate } = require('../src/private.cjs');

const shellURL = pathToFileURL(path.join(__dirname, '../src/private.html')).href;

function fixture() {
  const partitions = new Map();
  const filters = [];
  const navigations = [];
  const savePrompts = [];
  const saveChoices = [];
  const session = {
    fromPartition(name) {
      const partition = Object.assign(new EventEmitter(), {
        setPermissionCheckHandler(handler) { this.check = handler; },
        setPermissionRequestHandler(handler) { this.request = handler; },
        setDevicePermissionHandler(handler) { this.device = handler; },
        setDisplayMediaRequestHandler(handler) { this.capture = handler; },
        async closeAllConnections() { this.disconnected = true; },
        async clearData() { this.cleared = true; },
      });
      partitions.set(name, partition);
      return partition;
    },
  };
  class Contents extends EventEmitter {
    constructor(preferences) {
      super();
      this.session = preferences.session;
      this.ipc = { handle: (channel, handler) => {
        assert.equal(channel, 'private:command');
        this.command = handler;
      } };
      this.mainFrame = {
        url: '',
        isDestroyed: () => this.isDestroyed(),
        send: (...args) => { this.lastMessage = args; },
      };
      this.navigationHistory = {
        canGoBack: () => true,
        canGoForward: () => true,
        goBack: () => navigations.push('back'),
        goForward: () => navigations.push('forward'),
      };
    }
    isDestroyed() { return !!this.destroyed; }
    isCrashed() { return false; }
    setWindowOpenHandler(handler) { this.popup = handler; }
    getURL() { return this.mainFrame.url; }
    getTitle() { return this.title || ''; }
    focus() { this.focused = true; }
    reload() { navigations.push('reload'); }
    stop() { navigations.push('stop'); }
    async loadURL(url) {
      this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
      this.mainFrame.url = url;
      navigations.push(url);
      this.emit('did-navigate', {}, url);
      this.emit('did-stop-loading');
    }
    close() {
      this.destroyed = true;
      this.emit('destroyed');
    }
  }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new Contents(options.webPreferences);
      this.views = new Set();
      this.contentView = {
        addChildView: view => { this.views.add(view); this.view = view; },
        removeChildView: view => this.views.delete(view),
      };
    }
    isDestroyed() { return this.webContents.isDestroyed(); }
    getContentSize() { return [640, 420]; }
    setTitle(title) { this.title = title; }
    focus() { this.focused = true; }
    close() { this.destroy(); }
    async loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    destroy() {
      this.webContents.close();
      this.emit('closed');
    }
  }
  class WebContentsView {
    constructor(options) {
      this.options = options;
      this.webContents = new Contents(options.webPreferences);
    }
    setBounds(bounds) { this.bounds = bounds; }
    setVisible(visible) { this.visible = visible; }
  }
  const open = options => openPrivate({
    BrowserWindow, WebContentsView, session,
    dialog: {
      showErrorBox() { assert.fail('local shell failed to load'); },
      showSaveDialogSync(owner, options) {
        savePrompts.push({ owner, options });
        return saveChoices.shift();
      },
    },
    securePreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    searchEngine: 'duckduckgo',
    installFilter: value => filters.push(value),
    ...options,
  });
  function popup(opener, url, { defer = false } = {}) {
    const response = opener.popup({ url });
    assert.equal(response.action, 'allow');
    const child = new BrowserWindow(response.overrideBrowserWindowOptions);
    if (!defer) opener.emit('did-create-window', child);
    return child;
  }
  return { open, partitions, filters, popup, navigations, savePrompts, saveChoices };
}

function event() {
  return { prevented: false, preventDefault() { this.prevented = true; } };
}

function command(win) {
  const shell = win.webContents;
  return (name, value) => shell.command({ sender: shell, senderFrame: shell.mainFrame }, name, value);
}

test('private tabs share only their window session and keep independent navigation state', async () => {
  const { open, navigations, filters } = fixture();
  const appearance = { theme: 'plum' };
  const overlay = { height: 46, color: '#191120', symbolColor: '#ececf5' };
  const win = open({ appearance, overlay });
  const request = command(win);
  const first = win.view;
  const initial = request('get');
  assert.equal(initial.tabs.length, 1);
  const [firstTab] = initial.tabs;
  assert.equal(initial.active, firstTab.id);
  assert.deepEqual(firstTab, {
    id: firstTab.id, url: 'about:blank', title: 'New tab', error: null, loading: false,
    pinned: false, favicon: undefined, iconRevision: undefined,
  });
  assert.equal(initial.url, '');
  assert.deepEqual(initial.appearance, appearance);
  assert.equal(win.options.titleBarStyle, 'hidden');
  assert.deepEqual(win.options.titleBarOverlay, overlay);
  assert.deepEqual(first.bounds, { x: 68, y: 98, width: 572, height: 322 });
  assert.equal(first.visible, false);

  assert.equal(request('navigate', 'first.test'), true);
  first.webContents.title = 'First page';
  first.webContents.emit('page-title-updated', {}, 'First page');
  assert.equal(first.visible, true);
  assert.equal(request('tab'), true);
  const second = win.view;
  const secondId = request('get').active;
  assert.notEqual(secondId, firstTab.id);
  assert.equal(second.webContents.session, first.webContents.session);
  assert.deepEqual(filters, [first.webContents.session]);
  assert.equal(first.visible, false);
  assert.equal(second.visible, false);
  assert.deepEqual(win.webContents.lastMessage, ['private:focus-address']);
  assert.equal(request('select', 'unknown'), false);
  assert.equal(request('searchEngine', 'unknown'), false);
  assert.equal(request('searchEngine', 'bing'), true);
  assert.equal(request('navigate', 'second query'), true);
  assert.equal(navigations.at(-1), 'https://www.bing.com/search?q=second%20query');
  assert.equal(request('pin', secondId), true);
  assert.deepEqual(request('get').tabs.map(tab => tab.id), [secondId, firstTab.id]);
  assert.equal(request('get').tabs[0].pinned, true);

  const failedURL = 'https://failed.test/';
  second.webContents.emit('did-start-navigation', { isMainFrame: true, url: failedURL });
  second.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', failedURL, true);
  assert.equal(request('get').url, failedURL);
  assert.equal(request('get').failed, true);
  assert.equal(second.visible, false);
  assert.deepEqual(win.webContents.lastMessage, ['private:state', request('get')]);
  assert.equal(request('select', firstTab.id), true);
  assert.equal(request('get').url, 'https://first.test/');
  assert.equal(request('get').failed, false);
  assert.equal(request('get').tabs[1].title, 'First page');
  assert.equal(first.visible, true);
  first.webContents.emit('did-start-navigation', { isMainFrame: true, url: failedURL });
  assert.equal(request('get').tabs[1].loading, true);
  assert.equal(request('stop'), true);
  assert.equal(navigations.at(-1), 'stop');
  assert.equal(request('get').tabs[1].loading, false);

  assert.equal(request('close', secondId), true);
  assert.equal(second.webContents.isDestroyed(), true);
  assert.deepEqual([...win.views], [first]);
  assert.equal(win.isDestroyed(), false);
  assert.equal(request('close', firstTab.id), true);
  await new Promise(setImmediate);
  assert.equal(win.isDestroyed(), true);
  assert.equal(first.webContents.isDestroyed(), true);
  assert.equal(first.webContents.session.cleared, true);
});

test('private shortcuts switch, navigate, and close from the active tab or shell', () => {
  const { open, navigations } = fixture();
  const win = open();
  const request = command(win);
  const shell = win.webContents;
  function press(contents, key, modifiers) {
    const input = event();
    contents.emit('before-input-event', input, { type: 'keyDown', key, ...modifiers });
    return input.prevented;
  }
  const ctrl = { control: true };
  const firstId = request('get').active;
  const first = win.view.webContents;
  request('navigate', 'first.test');
  assert.equal(press(first, 'T', ctrl), true);
  const secondId = request('get').active;
  const second = win.view.webContents;
  assert.equal(press(first, 'W', ctrl), false);
  request('navigate', 'second.test');
  assert.equal(press(second, 'ArrowLeft', { alt: true }), true);
  assert.equal(press(second, 'ArrowRight', { alt: true }), true);
  assert.equal(press(second, 'R', ctrl), true);
  assert.deepEqual(navigations.slice(-3), ['back', 'forward', 'reload']);

  assert.equal(press(second, 'Tab', ctrl), true);
  assert.equal(request('get').active, firstId);
  assert.equal(press(first, 'Tab', { ...ctrl, shift: true }), true);
  assert.equal(request('get').active, secondId);
  assert.equal(press(second, 'L', ctrl), true);
  assert.equal(shell.focused, true);
  assert.deepEqual(shell.lastMessage, ['private:focus-address']);
  assert.equal(press(shell, 'W', ctrl), true);
  assert.equal(request('get').active, firstId);
  assert.equal(second.isDestroyed(), true);
  assert.equal(press(first, 'W', ctrl), true);
  assert.equal(win.isDestroyed(), true);
});

test('private favicons publish pixels for background tabs and clear on document changes', { timeout: 2000 }, async () => {
  const { open } = fixture();
  const win = open();
  const request = command(win);
  const first = win.view;
  const firstId = request('get').active;
  request('navigate', 'first.test');
  request('tab');
  const active = request('get').active;
  const pixels = new Uint8Array(4096).fill(42);
  first.webContents.executeJavaScriptInIsolatedWorld = async () => pixels.buffer;

  await new Promise(resolve => {
    const frame = win.webContents.mainFrame;
    const send = frame.send;
    frame.send = (channel, snapshot) => {
      send(channel, snapshot);
      if (channel === 'private:state' && snapshot.tabs.find(tab => tab.id === firstId).favicon) resolve();
    };
    first.webContents.emit('page-favicon-updated', {}, ['data:image/png;base64,AA==']);
  });
  assert.equal(request('get').active, active);
  assert.equal(first.visible, false);
  const icon = request('get').tabs.find(tab => tab.id === firstId);
  assert.deepEqual(icon.favicon, pixels);
  assert.equal(typeof icon.iconRevision, 'number');
  request('select', firstId);
  request('navigate', 'other.test');
  assert.equal(request('get').tabs[0].favicon, undefined);
  assert.equal(request('get').tabs[0].iconRevision, undefined);
  win.destroy();
});

test('private windows isolate memory sessions and close their owned popup trees', async () => {
  const { open, partitions, filters, popup } = fixture();
  const first = open();
  const second = open();
  const page = first.view.webContents;
  const other = second.view.webContents;
  assert.notEqual(page.session, other.session);
  assert.notEqual(page.session, first.webContents.session);
  assert.deepEqual(filters, [page.session, other.session]);
  for (const name of partitions.keys()) assert.match(name, /^private-/);
  assert.match(first.options.title, /Private/);
  assert.ok(first.options.webPreferences.preload.endsWith('private-preload.cjs'));
  assert.equal(first.view.options.webPreferences.preload, undefined);
  const child = popup(page, 'https://example.test/');
  const nested = popup(child.webContents, 'about:blank');
  assert.equal(child.webContents.session, page.session);
  assert.equal(nested.webContents.session, page.session);
  assert.equal(nested.options.webPreferences.preload, undefined);
  assert.equal(filters.length, 2);
  const title = event();
  nested.webContents.emit('page-title-updated', title, 'Spoofed title');
  assert.equal(title.prevented, true);
  assert.match(nested.title, /Private/);
  first.destroy();
  await new Promise(setImmediate);
  assert.equal(page.isDestroyed(), true);
  assert.equal(child.isDestroyed(), true);
  assert.equal(nested.isDestroyed(), true);
  assert.equal(other.isDestroyed(), false);
  assert.equal(page.session.cleared, true);
  assert.equal(page.session.disconnected, true);
  assert.equal(other.session.cleared, undefined);
});

test('only the exact local shell frame can control private navigation', () => {
  const { open, navigations } = fixture();
  const win = open();
  const shell = win.webContents;
  const page = win.view.webContents;
  const frame = shell.mainFrame;
  assert.equal(frame.url, shellURL);
  const request = (name, value) => shell.command({ sender: shell, senderFrame: frame }, name, value);
  assert.equal(shell.command({ sender: page, senderFrame: frame }, 'navigate', 'other'), false);
  assert.equal(shell.command({ sender: shell, senderFrame: { ...frame } }, 'navigate', 'other'), false);
  frame.url += '#other';
  assert.equal(request('navigate', 'other'), false);
  frame.url = shellURL;
  assert.equal(request('navigate', 'file:///tmp/private'), false);
  assert.equal(request('navigate', 'private query'), true);
  assert.equal(request('back'), true);
  assert.equal(request('forward'), true);
  assert.equal(request('reload'), true);
  assert.deepEqual(navigations, ['https://duckduckgo.com/?q=private%20query', 'back', 'forward', 'reload']);
  assert.deepEqual(shell.popup({ url: 'https://example.test/' }), { action: 'deny' });
  assert.deepEqual(page.popup({ url: 'file:///tmp/private' }), { action: 'deny' });
  for (const name of ['will-navigate', 'will-redirect']) {
    const navigation = Object.assign(event(), { url: 'file:///tmp/private' });
    page.emit(name, navigation);
    assert.equal(navigation.prevented, true);
  }
  const key = event();
  page.emit('before-input-event', key, { type: 'keyDown', control: true, key: 'L' });
  assert.equal(key.prevented, true);
  assert.equal(shell.focused, true);
  assert.deepEqual(shell.lastMessage, ['private:focus-address']);
});

test('panic preserves established private navigation and denies new popups', () => {
  const { open, popup } = fixture();
  let paused = false;
  const win = open({ hidden: () => paused });
  const page = win.view.webContents;
  const url = 'https://example.test/';
  const existing = popup(page, url).webContents;
  const late = popup(page, url, { defer: true });
  paused = true;
  for (const contents of [page, existing]) {
    const redirect = event();
    contents.emit('will-redirect', redirect, url);
    assert.equal(redirect.prevented, false);
    assert.equal(contents.popup({ url }).action, 'deny');
  }
  page.emit('did-create-window', late);
  assert.equal(late.isDestroyed(), true);
  paused = false;
  assert.equal(page.popup({ url }).action, 'allow');
  win.destroy();
});

test('private tabs, toolbar and popups route paste to the focused contents', () => {
  const { open, popup } = fixture();
  const win = open();
  const page = win.view.webContents;
  for (const target of [win.webContents, page, popup(page, 'https://example.test/').webContents]) {
    let pasted = 0;
    target.isFocused = () => true;
    target.paste = () => pasted++;
    target.emit('before-input-event', event(), { type: 'keyDown', control: true, key: 'v' });
    assert.equal(pasted, 1);
  }
});

test('private sessions deny permissions and only confirmed, owned downloads get a save path', () => {
  const { open, popup, savePrompts, saveChoices } = fixture();
  const win = open();
  const page = win.view.webContents;
  const shell = win.webContents;
  for (const partition of [page.session, shell.session]) {
    assert.equal(partition.check(), false);
    assert.equal(partition.device(), false);
    partition.request(null, 'geolocation', result => assert.equal(result, false));
    partition.capture(null, result => assert.deepEqual(result, {}));
  }
  const download = new EventEmitter();
  download.getFilename = () => '..\\example.txt';
  download.setSavePath = target => { download.target = target; };
  download.cancel = () => { download.cancelled = true; };
  for (const [partition, source] of [[shell.session, shell], [page.session, shell]]) {
    const denied = event();
    partition.emit('will-download', denied, download, source);
    assert.equal(denied.prevented, true);
    assert.equal(savePrompts.length, 0);
  }
  const cancelled = event();
  page.session.emit('will-download', cancelled, download, page);
  assert.equal(cancelled.prevented, true);
  assert.equal(download.target, undefined);
  const child = popup(page, 'https://example.test/');
  const target = path.resolve('chosen.txt');
  saveChoices.push(target);
  const allowed = event();
  page.session.emit('will-download', allowed, download, child.webContents);
  assert.equal(allowed.prevented, false);
  assert.equal(savePrompts[1].owner, child);
  assert.match(savePrompts[1].options.title, /Private/);
  assert.equal(savePrompts[1].options.defaultPath, 'example.txt');
  assert.equal(download.target, target);
  win.destroy();
  assert.equal(download.cancelled, true);
});

test('private chrome exposes its bridge only to a local main frame and strips event objects', async () => {
  const source = readFileSync(path.join(__dirname, '../src/private-preload.cjs'), 'utf8');
  const listeners = new Map();
  function load(isMainFrame, protocol) {
    let bridge;
    runInNewContext(source, {
      process: { isMainFrame },
      location: { protocol },
      require: name => {
        assert.equal(name, 'electron');
        return {
          contextBridge: { exposeInMainWorld(key, api) {
            assert.equal(key, 'privateBrowsing');
            bridge = api;
          } },
          ipcRenderer: {
            invoke: async (...args) => args,
            on: (channel, listener) => listeners.set(channel, listener),
          },
        };
      },
    });
    return bridge;
  }
  assert.equal(load(false, 'file:'), undefined);
  assert.equal(load(true, 'https:'), undefined);
  const bridge = load(true, 'file:');
  assert.deepEqual(await bridge.command('navigate', 'example.test'), ['private:command', 'navigate', 'example.test']);
  const state = { url: 'https://example.test/' };
  assert.equal(bridge.onState((...args) => assert.deepEqual(args, [state])), undefined);
  assert.equal(bridge.onFocusAddress((...args) => assert.deepEqual(args, [])), undefined);
  listeners.get('private:state')({ sender: 'electron' }, state);
  listeners.get('private:focus-address')({ sender: 'electron' });
});
