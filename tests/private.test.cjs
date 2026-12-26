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
    focus() { this.focused = true; }
    reload() { navigations.push('reload'); }
    async loadURL(url) {
      this.mainFrame.url = url;
      navigations.push(url);
      this.emit('did-navigate', {}, url);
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
      this.contentView = { addChildView: view => { this.view = view; } };
    }
    isDestroyed() { return this.webContents.isDestroyed(); }
    getContentSize() { return [640, 420]; }
    setTitle(title) { this.title = title; }
    focus() { this.focused = true; }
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
