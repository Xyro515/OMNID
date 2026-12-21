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
  return { active: work.id, searchEngine: 'google', workspaces: [personal, work] };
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

async function startWithState(raw, { confirm, clearData, rename, locked = false, alreadyOwnsLock = false } = {}) {
  const app = new EventEmitter();
  let quit = false;
  let error;
  let win;
  let command;
  const writes = [];
  const visible = new Set();
  let menu;
  let savedRaw = raw;
  let temporaryRaw;
  const partitions = new Map();
  const cleanup = [];
  let lockRequests = 0;
  class Contents extends EventEmitter {
    url = '';
    requests = [];
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    setWindowOpenHandler(handler) { this.open = handler; }
    send(channel) { this.emit(channel); }
    focus() {}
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
    close() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit('destroyed');
    }
  }
  class Window extends EventEmitter {
    constructor(options) {
      super();
      win = this;
      this.options = options;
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
    isFullScreen() { return Boolean(this.fullScreen); }
    setFullScreen(value) { this.fullScreen = value; }
    focus() {}
  }
  class TabView {
    constructor({ webPreferences }) {
      this.webContents = new Contents();
      this.webContents.session = webPreferences.session;
    }
    setBounds(bounds) { this.bounds = bounds; }
    setVisible(value) { this.visible = value; }
    getVisible() { return this.visible; }
  }
  app.getPath = () => __dirname;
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
    WebContentsView: TabView,
    Menu: {
      setApplicationMenu() {},
      buildFromTemplate: items => ({ popup: () => { menu = items; } }),
    },
    dialog: {
      showErrorBox: (...message) => { error = message.join(' '); },
      showMessageBox: confirm,
    },
    ipcMain: { handle: (_channel, handler) => { command = handler; } },
    session: {
      fromPartition(id) {
        if (!partitions.has(id)) {
          partitions.set(id, {
            setPermissionRequestHandler() {},
            setPermissionCheckHandler() {},
            setDevicePermissionHandler() {},
            setDisplayMediaRequestHandler() {},
            async clearData() { cleanup.push(['data', id]); await clearData?.(); },
            async clearAuthCache() { cleanup.push(['auth', id]); },
            async closeAllConnections() { cleanup.push(['connections', id]); },
          });
        }
        return partitions.get(id);
      },
    },
  };
  const mockedFS = {
    readFileSync: () => savedRaw,
    writeFileSync: (file, value) => {
      writes.push(file);
      temporaryRaw = value;
    },
    renameSync: (from, to) => {
      writes.push(from, to);
      rename?.(JSON.parse(temporaryRaw));
      savedRaw = temporaryRaw;
    },
  };
  const file = require.resolve('../src/main.cjs');
  const load = compileFunction(fs.readFileSync(file, 'utf8'), ['require', '__dirname'], { filename: file });
  const fromMain = require('node:module').createRequire(file);
  load(name => ({ electron, 'node:fs': mockedFS })[name] ?? fromMain(name), require('node:path').dirname(file));
  await new Promise(resolve => setImmediate(resolve));
  return { win, quit, error, visible, writes, command, partitions, cleanup, lockRequests,
    getMenu: () => menu, getSavedRaw: () => savedRaw };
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
  popup.session = nested.session = first.webContents.session;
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
  const popup = new win.webContents.constructor();
  const nested = new win.webContents.constructor();
  popup.session = nested.session = detached.webContents.session;
  detached.webContents.emit('did-create-window', { webContents: popup });
  popup.emit('did-create-window', { webContents: nested });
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
  const late = new win.webContents.constructor();
  nested.emit('did-create-window', { webContents: late });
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
      let failRename = false;
      const { win, command, visible, getSavedRaw, partitions } = await startWithState(JSON.stringify(fixture), {
        rename() {
          if (failRename) throw new Error('synthetic rename failure');
        },
      });
      const run = (action, value) =>
        command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, action, value);
      const before = structuredClone(run('get'));
      const raw = getSavedRaw();
      const [source] = visible;

      failRename = true;
      assert.equal(run(name, arg), false);
      assert.equal(getSavedRaw(), raw);
      assert.deepEqual(run('get'), before);
      assert.deepEqual([...visible], [source]);
      assert.equal(source.webContents.isDestroyed(), false);
      assert.deepEqual([...partitions.keys()], ['persist:workspace-' + work.id]);

      failRename = false;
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
    rename(next) {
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
  const popup = new win.webContents.constructor();
  popup.session = view.webContents.session;
  view.webContents.emit('did-create-window', { webContents: popup });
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
  shell.on('focus-address', () => { focusRequests++; });
  function press(contents, key, modifiers = {}) {
    let prevented = false;
    contents.emit('before-input-event', { preventDefault: () => { prevented = true; } },
      { type: 'keyDown', key, ...modifiers });
    return prevented;
  }
  assert.equal(press(first.webContents, 't', { control: true }), true);
  assert.equal(focusRequests, 1);
  assert.equal(press(first.webContents, 'w', { control: true }), false);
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
