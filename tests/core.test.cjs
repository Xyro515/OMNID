const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const { address, canRun, newTab, newWorkspace, pageURL, restore, snapshot } = require('../src/core.cjs');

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
  return { active: work.id, workspaces: [personal, work] };
}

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

async function startWithState(raw) {
  const app = new EventEmitter();
  let quit = false;
  let error;
  let win;
  let command;
  const writes = [];
  const visible = new Set();
  class Contents extends EventEmitter {
    setWindowOpenHandler(handler) { this.open = handler; }
    send(channel) { this.emit(channel); }
    focus() {}
    loadURL() { return Promise.resolve(); }
  }
  class Window extends EventEmitter {
    constructor() {
      super();
      win = this;
      this.webContents = new Contents();
      this.webContents.mainFrame = {};
      this.contentView = {
        addChildView: view => visible.add(view),
        removeChildView: view => visible.delete(view),
      };
    }
    loadFile(file) {
      this.webContents.mainFrame.url = require('node:url').pathToFileURL(file).href;
      this.webContents.emit('did-finish-load');
    }
    getContentSize() { return [1280, 820]; }
    isDestroyed() { return false; }
    focus() {}
  }
  class TabView {
    constructor() { this.webContents = new Contents(); }
    setBounds() {}
  }
  app.getPath = () => __dirname;
  app.whenReady = () => Promise.resolve();
  app.quit = () => { quit = true; };
  const electron = {
    app,
    BrowserWindow: Window,
    WebContentsView: TabView,
    dialog: { showErrorBox: (...message) => { error = message.join(' '); } },
    ipcMain: { handle: (_channel, handler) => { command = handler; } },
    session: { fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      setDisplayMediaRequestHandler() {},
    }) },
  };
  const mockedFS = {
    readFileSync: () => raw,
    writeFileSync: file => writes.push(file),
    renameSync: (from, to) => writes.push(from, to),
  };
  const file = require.resolve('../src/main.cjs');
  const load = compileFunction(fs.readFileSync(file, 'utf8'), ['require', '__dirname'], { filename: file });
  const fromMain = require('node:module').createRequire(file);
  load(name => ({ electron, 'node:fs': mockedFS })[name] ?? fromMain(name), require('node:path').dirname(file));
  await new Promise(resolve => setImmediate(resolve));
  return { win, quit, error, visible, writes, command };
}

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
  const popup = new win.webContents.constructor();
  const nested = new win.webContents.constructor();
  first.webContents.emit('did-create-window', { webContents: popup });
  popup.emit('did-create-window', { webContents: nested });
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
