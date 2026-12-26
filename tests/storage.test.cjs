const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { canRun, newTab, newWorkspace, snapshot } = require('../src/core.cjs');
const { createLibrary, librarySchema } = require('../src/library-store.cjs');
const { normalize, organize } = require('../src/organization.cjs');
const { defaults, parsePersonalization } = require('../src/personalization.cjs');

const defaultAppearance = {
  theme: 'graphite', accent: 'rose', wallpaper: 'twilight', clock: '24h',
  quickLinks: true, reduceMotion: false, density: 'comfortable',
};

function profile(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-storage-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function freshState() {
  const personal = newWorkspace('Personal');
  const work = newWorkspace('Work', 1);
  return { active: personal.id, searchEngine: 'google', workspaces: [personal, work] };
}

const { openStore } = require('../src/storage.cjs');
const { createIconCache } = require('../src/icon-cache.cjs');

test('personalization is detached, scoped to the exact workspace, and retained until removal', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const [personal, originalWork] = store.state.workspaces;
  const work = { ...originalWork, id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa' };
  const state = { ...store.state, workspaces: [personal, work] };
  const initial = {
    tiles: null, live: false, keys: false, effects: false, muted: false, cursor: 'system',
    dark: false, shader: 'none', exceptions: [], gaming: false,
  };
  const settings = {
    ...initial, tiles: [{ name: 'Docs', url: 'https://example.test/guide', folder: '' }],
    exceptions: ['https://example.test'], live: true,
  };
  try {
    store.save(state);
    assert.deepEqual(store.personalization(work.id), initial);
    store.savePersonalization(work.id, settings);
    const returned = store.personalization(work.id);
    returned.tiles[0].name = 'Changed';
    returned.exceptions.push('https://other.test');
    assert.deepEqual(store.personalization(work.id), settings);
    assert.deepEqual(store.personalization(personal.id), initial);
    assert.equal(store.personalization(work.id.toUpperCase()), undefined);
    assert.throws(() => store.savePersonalization(work.id.toUpperCase(), settings), /Invalid workspace/);
    const updatedPersonal = { ...personal, tabs: [...personal.tabs, newTab()] };
    store.save({ ...state, workspaces: [updatedPersonal, work] });
    store.save({ ...state, workspaces: [updatedPersonal, { ...work, archived: true, deleting: true }] });
    assert.deepEqual(store.personalization(work.id), settings);
  } finally {
    store.close(true);
  }

  const reopened = openStore(directory, assert.fail);
  try {
    assert.deepEqual(reopened.personalization(work.id), settings);
    const removed = { ...reopened.state, workspaces: [reopened.state.workspaces[0]] };
    const exec = DatabaseSync.prototype.exec;
    const failCommit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (sql === 'COMMIT') throw new Error('Simulated removal commit failure');
      return exec.call(this, sql);
    });
    try {
      assert.throws(() => reopened.save(removed), /Simulated removal commit failure/);
    } finally {
      failCommit.mock.restore();
    }
    assert.deepEqual(reopened.personalization(work.id), settings);
    reopened.save(removed);
    assert.equal(reopened.personalization(work.id), undefined);
    reopened.save(state);
    assert.deepEqual(reopened.personalization(work.id), initial);
  } finally {
    reopened.close(true);
  }
});

test('personalization validates the complete shape, list limits, and safe URLs', () => {
  const first = defaults();
  first.exceptions.push('https://example.test');
  assert.deepEqual(defaults().exceptions, []);
  const tile = { name: 'Docs', url: 'HTTPS://Example.test:443/guide', folder: 'Reference' };
  const input = { ...defaults(), tiles: [tile], exceptions: ['http://example.test:8080'], cursor: 'cross', shader: 'mono' };
  const parsed = parsePersonalization(input);
  assert.deepEqual(parsed, { ...input, tiles: [{ ...tile, url: 'https://example.test/guide' }] });
  assert.notEqual(parsed.tiles[0], tile);
  assert.deepEqual(parsePersonalization({ ...defaults(), tiles: [] }).tiles, []);
  assert.equal(parsePersonalization({ ...defaults(), tiles: Array(40).fill(tile) }).tiles.length, 40);
  assert.equal(parsePersonalization({ ...defaults(), exceptions: Array(64).fill('https://example.test') }).exceptions.length, 64);

  for (const url of ['about:blank', 'file:///tmp/private', 'https://user:pass@example.test/', 'https://@example.test/',
    'https://example.test/?query=private', 'https://example.test/#private', 'https://example.test/?', 'https://example.test/#',
    'https://example.test/reset-password', 'https://example.test/%6Fauth/callback', 'https://example.test/%2fprivate']) {
    assert.equal(parsePersonalization({ ...defaults(), tiles: [{ ...tile, url }] }), null, url);
  }
  for (const origin of ['https://example.test/', 'https://example.test/path', 'HTTPS://example.test',
    'https://example.test:443', 'https://example.test?', 'https://user@example.test', 'file://example.test']) {
    assert.equal(parsePersonalization({ ...defaults(), exceptions: [origin] }), null, origin);
  }
  for (const changes of [{ extra: true }, { muted: 1 }, { live: 'false' }, { keys: null }, { gaming: undefined },
    { effects: 0 }, { dark: [] }, { cursor: 'crosshair' }, { shader: 'custom' }, { tiles: Array(1) },
    { tiles: Array(41).fill(tile) }, { exceptions: Array(65).fill('https://example.test') },
    { tiles: [{ ...tile, name: '' }] }, { tiles: [{ ...tile, name: 'a'.repeat(41) }] },
    { tiles: [{ ...tile, folder: 'a'.repeat(33) }] }, { tiles: [{ ...tile, extra: false }] }]) {
    assert.equal(parsePersonalization({ ...defaults(), ...changes }), null);
  }
  assert.equal(parsePersonalization({ tiles: null }), null);
});

test('personalization and appearance commit together and roll back together', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const id = store.state.active;
  const settings = { ...defaults(), tiles: [], effects: true };
  const appearance = { ...defaultAppearance, theme: 'midnight', quickLinks: false };
  try {
    assert.throws(() => store.savePersonalization(id, settings, null), /Invalid appearance/);
    assert.throws(() => store.savePersonalization(id, { ...settings, keys: 1 }, appearance), /Invalid personalization/);
    const exec = DatabaseSync.prototype.exec;
    const failCommit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (sql === 'COMMIT') throw new Error('Simulated personalization commit failure');
      return exec.call(this, sql);
    });
    try {
      assert.throws(() => store.savePersonalization(id, settings, appearance), /Simulated personalization commit failure/);
    } finally {
      failCommit.mock.restore();
    }
    assert.deepEqual(store.personalization(id), defaults());
    assert.deepEqual(store.appearance, defaultAppearance);
    inspect(directory, db => assert.equal(db.prepare('SELECT theme FROM themes').get().theme, defaultAppearance.theme));
    store.savePersonalization(id, settings, appearance);
    assert.deepEqual(store.personalization(id), settings);
    assert.deepEqual(store.appearance, appearance);
  } finally {
    store.close(true);
  }
  const reopened = openStore(directory, assert.fail);
  try {
    assert.deepEqual(reopened.personalization(id), settings);
    assert.deepEqual(reopened.appearance, appearance);
  } finally {
    reopened.close(true);
  }
});

test('opening a profile rejects invalid persisted settings and case-mismatched owners', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const work = { ...store.state.workspaces[1], id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb' };
  try {
    store.save({ ...store.state, workspaces: [store.state.workspaces[0], work] });
    store.savePersonalization(work.id, defaults());
  } finally {
    store.close(true);
  }
  const filename = path.join(directory, 'workspaces.sqlite');
  inspect(directory, db => db.prepare('UPDATE workspace_personalization SET workspace_id = ?').run(work.id.toUpperCase()));
  let before = fs.readFileSync(filename);
  assert.throws(() => openStore(directory, assert.fail), /Invalid personalization workspace reference/);
  assert.deepEqual(fs.readFileSync(filename), before);
  inspect(directory, db => db.prepare('UPDATE workspace_personalization SET workspace_id = ?, settings = ?')
    .run(work.id, JSON.stringify({ ...defaults(), tiles: [{ name: 'Private', url: 'https://example.test/?token=1', folder: '' }] })));
  before = fs.readFileSync(filename);
  assert.throws(() => openStore(directory, assert.fail), /Invalid personalization settings/);
  assert.deepEqual(fs.readFileSync(filename), before);
});

test('lazy site pixels are bound to workspace, tab and origin, without storing a full URL', t => {
  const directory = profile(t);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: text => {
      assert.ok(!text.includes('private-path'));
      return Buffer.from(text).reverse();
    },
    decryptString: bytes => bytes.reverse().toString(),
  };
  const state = freshState();
  const owner = state.workspaces[0];
  const tab = owner.tabs[0];
  tab.url = 'https://example.org/private-path?secret';
  const cache = createIconCache(directory, storage, () => state);
  tab.favicon = new Uint8Array(4096).fill(45);
  tab.iconRevision = 3;
  cache.flush();
  const restorePixels = (workspaceId, id, url) => {
    const restored = { id, url };
    createIconCache(directory, storage, () => ({ workspaces: [{ id: workspaceId, tabs: [restored] }] }));
    return restored.favicon;
  };
  const origin = 'https://example.org/';
  assert.deepEqual(restorePixels(owner.id, tab.id, origin), tab.favicon);
  assert.equal(restorePixels(randomUUID(), tab.id, origin), undefined);
  assert.equal(restorePixels(owner.id, randomUUID(), origin), undefined);
  assert.equal(restorePixels(owner.id, tab.id, 'https://other.test/'), undefined);
  owner.deleting = true;
  cache.flush();
  assert.equal(restorePixels(owner.id, tab.id, origin), undefined);
  fs.writeFileSync(path.join(directory, 'tab-icons.bin'), 'bad');
  assert.equal(restorePixels(owner.id, tab.id, origin), undefined);
  assert.equal(createIconCache(directory, undefined, () => state), undefined);
});

test('lazy site pixels survive a restart with 513 open tabs', t => {
  const directory = profile(t);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: text => Buffer.from(text).reverse(),
    decryptString: bytes => bytes.reverse().toString(),
  };
  const state = freshState();
  const owner = state.workspaces[0];
  owner.tabs = Array.from({ length: 513 }, (_, index) => ({
    ...newTab(),
    url: `https://site-${index}.example.org/`,
    favicon: new Uint8Array(4096).fill(1 + index % 255),
    iconRevision: 1,
  }));
  createIconCache(directory, storage, () => state).flush();

  const tabs = owner.tabs.map(({ id, url }) => ({ id, url }));
  createIconCache(directory, storage, () => ({ workspaces: [{ id: owner.id, tabs }] }));
  assert.deepEqual(tabs.at(-1).favicon, owner.tabs.at(-1).favicon, 'the 513th tab keeps its pixels');
  assert.deepEqual(tabs.map(tab => tab.favicon), owner.tabs.map(tab => tab.favicon));

  // A tab closed just before a crash can still occupy a slot in the previous batch.
  const survivors = tabs.slice(1).map(({ id, url }) => ({ id, url }));
  createIconCache(directory, storage, () => ({ workspaces: [{ id: owner.id, tabs: survivors }] }));
  assert.deepEqual(survivors.at(-1).favicon, owner.tabs.at(-1).favicon, 'restore past a stale batch boundary');
});

function inspect(directory, query) {
  const db = new DatabaseSync(path.join(directory, 'workspaces.sqlite'));
  try {
    return query(db);
  } finally {
    db.close();
  }
}

function makeVersionOne(directory, { staged = false } = {}) {
  const markerName = 'workspaces.sqlite.cutover';
  const stageName = '.workspaces-sqlite-Abcd12';
  const location = staged ? path.join(directory, stageName) : directory;
  if (staged) fs.mkdirSync(location);
  fs.writeFileSync(path.join(location, markerName), stageName);
  if (staged) fs.linkSync(path.join(location, markerName), path.join(directory, markerName));
  const state = freshState();
  const [personal, work] = state.workspaces;
  personal.id = 'A' + personal.id.slice(1).toUpperCase();
  personal.tabs[0].id = 'B' + personal.tabs[0].id.slice(1).toUpperCase();
  personal.active = personal.tabs[0].id;
  state.active = personal.id;
  state.searchEngine = 'bing';
  work.archived = work.deleting = true;
  const db = new DatabaseSync(path.join(location, 'workspaces.sqlite'));
  try {
    db.exec(`
      BEGIN;
      PRAGMA application_id = 0x49425753;
      PRAGMA user_version = 1;
      CREATE TABLE workspaces (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    label TEXT,
    archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
    deleting INTEGER NOT NULL CHECK (deleting IN (0, archived)),
    active_tab_id TEXT NOT NULL,
    FOREIGN KEY (id, active_tab_id) REFERENCES tabs (workspace_id, id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT;
      CREATE TABLE tabs (
    id TEXT PRIMARY KEY COLLATE NOCASE,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id),
    position INTEGER NOT NULL CHECK (position >= 0),
    pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
    origin TEXT NOT NULL,
    path_ciphertext TEXT,
    UNIQUE (workspace_id, id),
    UNIQUE (workspace_id, position)
  ) STRICT;
      CREATE TABLE preferences (
    key TEXT PRIMARY KEY CHECK (key = 'searchEngine'),
    value TEXT NOT NULL
  ) STRICT;
      CREATE TABLE restore_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    active_workspace_id TEXT NOT NULL REFERENCES workspaces (id) DEFERRABLE INITIALLY DEFERRED,
    clean_exit INTEGER NOT NULL CHECK (clean_exit IN (0, 1)),
    window_x INTEGER,
    window_y INTEGER,
    window_width INTEGER,
    window_height INTEGER,
    window_maximized INTEGER
  ) STRICT;
    `);
    for (const [pos, workspace] of state.workspaces.entries()) {
      db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?, NULL, ?, ?, ?)')
        .run(workspace.id, pos, workspace.name, workspace.color, Number(workspace.archived),
          Number(workspace.deleting), workspace.active);
      db.prepare("INSERT INTO tabs VALUES (?, ?, 0, 0, 'about:blank', NULL)")
        .run(workspace.active, workspace.id);
    }
    db.prepare("INSERT INTO preferences VALUES ('searchEngine', ?)").run(state.searchEngine);
    db.prepare('INSERT INTO restore_state VALUES (1, ?, 0, -16, 32, 900, 700, 1)').run(state.active);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  return state;
}

test('a fresh profile can reopen its first committed state after an unclean exit', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  assert.equal(store.unclean, false);
  assert.equal(store.windowState, null);
  const next = { ...store.state, searchEngine: 'bing' };
  try {
    store.save(next);
  } finally {
    store.close();
  }

  const reopened = openStore(directory, assert.fail);
  try {
    assert.equal(reopened.unclean, true);
    assert.deepEqual(reopened.state, next);
  } finally {
    reopened.close(true);
  }

  const clean = openStore(directory, assert.fail);
  try {
    assert.equal(clean.unclean, false);
  } finally {
    clean.close(true);
  }
});

test('workspace organization survives restart with valid groups, emoji, order and selection', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const [workspace, other] = store.state.workspaces;
  const [first, loose, last, pinned] = [workspace.tabs[0], newTab(), newTab(), { ...newTab(), pinned: true }];
  const group = { id: randomUUID(), name: 'Reading', color: 'teal', collapsed: true, tabIds: [first.id, last.id] };
  const expected = {
    ...workspace, tabs: [pinned, first, last, loose], active: last.id,
    groups: [group], emoji: { [last.id]: '👩🏽‍💻', [pinned.id]: '📌' }, vertical: true,
  };
  const candidate = {
    ...expected, tabs: [pinned, first, loose, last],
    groups: [{ ...group, name: ' Reading ', tabIds: [last.id, pinned.id, first.id, other.active, last.id], extra: true },
      { ...group, id: randomUUID(), tabIds: [other.active] }],
    emoji: { ...expected.emoji, [other.active]: '🧪', [first.id]: 'text' },
  };
  try {
    store.save({ ...store.state, workspaces: [candidate, other] });
  } finally {
    store.close(true);
  }

  const reopened = openStore(directory, assert.fail);
  try {
    assert.deepEqual(reopened.state.workspaces, [expected, other]);
  } finally {
    reopened.close(true);
  }
});

test('organization commands keep the active tab, move whole groups and validate scoped targets', () => {
  const state = freshState();
  const [workspace, other] = state.workspaces;
  const [first, member, loose, pinned] = [workspace.tabs[0], newTab(), newTab(), { ...newTab(), pinned: true }];
  const initial = { ...workspace, tabs: [pinned, first, loose, member], active: member.id };
  let current = initial;
  function run(action, fields) {
    const arg = { workspaceId: workspace.id, action, ...fields };
    assert.equal(canRun({ ...state, workspaces: [current, other] }, 'organize', arg), true, action);
    current = organize(current, arg);
    assert.equal(current.active, member.id);
    for (const tab of current.tabs) assert.equal(tab, initial.tabs.find(candidate => candidate.id === tab.id));
  }
  function reject(action, fields) {
    const arg = { workspaceId: workspace.id, action, ...fields };
    assert.equal(canRun({ ...state, workspaces: [current, other] }, 'organize', arg), false, action);
    assert.equal(organize(current, arg), null);
  }
  const create = { id: first.id, name: ' Reading ', color: 'blue' };
  reject('create', { ...create, id: pinned.id });
  reject('create', { ...create, color: 'lime' });
  reject('create', { ...create, name: 'Bad\u202eName' });
  reject('create', { ...create, workspaceId: other.id });
  reject('vertical', { value: true, extra: true });
  run('create', create);
  const [{ id }] = current.groups;
  assert.deepEqual(organize(initial, { action: 'create', workspaceId: workspace.id, ...create }), current);
  reject('create', create);
  reject('shift', { id, delta: -1 });
  run('add', { id: member.id, groupId: id });
  reject('add', { id: pinned.id, groupId: id });
  reject('emoji', { id: other.active, value: '🧪' });
  reject('emoji', { id: member.id, value: '🚀🍎' });
  assert.deepEqual(current.tabs, [pinned, first, member, loose]);
  run('edit', { id, name: 'Notes', color: 'amber' });
  run('collapse', { id });
  run('vertical', { value: true });
  run('emoji', { id: member.id, value: '👩🏽‍💻' });
  run('create', { id: loose.id, name: 'Planning', color: 'rose' });
  run('shift', { id, delta: 1 });
  assert.deepEqual(current.tabs, [pinned, loose, first, member]);
  assert.deepEqual(current.groups[1], { id, name: 'Notes', color: 'amber', collapsed: true, tabIds: [first.id, member.id] });
  const rebuilt = normalize({ ...current, tabs: [pinned, loose, { ...first, pinned: true }] });
  assert.deepEqual(rebuilt.groups, [current.groups[0]]);
  assert.deepEqual(rebuilt.emoji, {});
  run('remove', { id: loose.id });
  run('ungroup', { id });
  run('emoji', { id: member.id, value: '' });
  run('vertical', { value: false });
  assert.deepEqual(current.groups, []);
  assert.deepEqual(current.emoji, {});
  assert.equal(current.vertical, false);
  assert.deepEqual(current.tabs, [pinned, loose, first, member]);
  assert.equal(initial.groups, undefined);
  assert.deepEqual(initial.tabs, [pinned, first, loose, member]);
});

test('appearance saves independently from workspace snapshots and survives restart after a failed save', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const accepted = {
    theme: 'plum', accent: 'lime', wallpaper: 'aurora', clock: 'hidden',
    quickLinks: false, reduceMotion: true, density: 'compact',
  };
  try {
    assert.deepEqual(store.appearance, defaultAppearance);
    assert.throws(() => store.saveAppearance({ ...accepted, wallpaper: 'file:///synthetic' }), /Invalid appearance/);
    store.saveAppearance(accepted);
    const exec = DatabaseSync.prototype.exec;
    const failCommit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (sql === 'COMMIT') throw new Error('Simulated appearance commit failure');
      return exec.call(this, sql);
    });
    try {
      assert.throws(() => store.saveAppearance(defaultAppearance), /Simulated appearance commit failure/);
    } finally {
      failCommit.mock.restore();
    }
    assert.deepEqual(store.appearance, accepted);
    store.save({ ...store.state, searchEngine: 'bing', appearance: defaultAppearance });
    assert.deepEqual(store.appearance, accepted);
  } finally {
    store.close(true);
  }
  const reopened = openStore(directory, assert.fail);
  try {
    assert.deepEqual(reopened.appearance, accepted);
    assert.equal(reopened.state.searchEngine, 'bing');
    assert.equal(reopened.unclean, false);
  } finally {
    reopened.close(true);
  }
  inspect(directory, db => db.exec('DELETE FROM themes'));
  assert.throws(() => openStore(directory, assert.fail), /Missing appearance/);
});

test('migration retains workspace identity, order and lifecycle while stripping live browsing data', t => {
  const directory = profile(t);
  const initial = freshState();
  const [personal, work] = initial.workspaces;
  const tab = { ...newTab(), pinned: true, url: 'https://docs.example.test/oauth/callback?code=lease#fragment',
    title: 'A private browser title', loading: true };
  personal.tabs.push(tab);
  personal.active = tab.id;
  work.label = ' Team label ';
  work.archived = work.deleting = true;
  initial.searchEngine = 'duckduckgo';
  initial.active = work.id;
  const legacy = path.join(directory, 'workspaces.json');
  const original = JSON.stringify(initial, null, 2) + '\r\n';
  fs.writeFileSync(legacy, original);
  const store = openStore(directory, assert.fail);
  const expected = snapshot({ ...initial, active: personal.id, workspaces: [
    { ...personal, tabs: [tab, personal.tabs[0]] }, work,
  ] });
  try {
    assert.deepEqual(store.state, expected);
  } finally {
    store.close(true);
  }
  const disk = fs.readFileSync(path.join(directory, 'workspaces.sqlite'));
  for (const forbidden of ['oauth/callback', 'lease', 'fragment', tab.title]) {
    assert.equal(disk.includes(forbidden), false);
  }
  assert.equal(fs.readFileSync(legacy, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['workspaces.json', 'workspaces.sqlite', 'workspaces.sqlite.cutover']);

  const reopened = openStore(directory, assert.fail);
  try {
    assert.deepEqual(reopened.state, expected);
  } finally {
    reopened.close(true);
  }
  fs.unlinkSync(path.join(directory, 'workspaces.sqlite'));
  assert.throws(() => openStore(directory, assert.fail), /missing after cutover/);
  assert.equal(fs.readFileSync(legacy, 'utf8'), original);
});

test('an interrupted staged installation resumes without importing legacy JSON again', t => {
  const directory = profile(t);
  const initial = freshState();
  const legacy = path.join(directory, 'workspaces.json');
  fs.writeFileSync(legacy, JSON.stringify(initial));
  const link = fs.linkSync;
  const denied = t.mock.method(fs, 'linkSync', (source, destination) => {
    if (destination.endsWith('workspaces.sqlite')) throw new Error('Simulated interruption');
    link(source, destination);
  });
  assert.throws(() => openStore(directory, assert.fail), /Simulated interruption/);
  denied.mock.restore();
  assert.equal(fs.existsSync(path.join(directory, 'workspaces.sqlite')), false);
  fs.writeFileSync(legacy, '{ invalid JSON');
  const store = openStore(directory, assert.fail);
  try {
    assert.deepEqual(store.state, initial);
    assert.equal(store.unclean, false);
  } finally {
    store.close(true);
  }
  assert.equal(fs.readFileSync(legacy, 'utf8'), '{ invalid JSON');
});

test('failed cutover marker publication leaves no abandoned private stage on retry', t => {
  const directory = profile(t);
  const initial = freshState();
  initial.workspaces[0].tabs[0].url = 'https://private.example.test/';
  const legacy = path.join(directory, 'workspaces.json');
  const marker = path.join(directory, 'workspaces.sqlite.cutover');
  fs.writeFileSync(legacy, JSON.stringify(initial));
  const unrelated = path.join(directory, '.workspaces-sqlite-other1');
  fs.mkdirSync(unrelated);
  fs.writeFileSync(path.join(unrelated, 'keep'), 'unrelated');
  const link = fs.linkSync;
  const interrupt = t.mock.method(fs, 'linkSync', (source, destination) => {
    if (destination === marker) throw new Error('Interrupted cutover publication');
    link(source, destination);
  });
  assert.throws(() => openStore(directory, assert.fail), /Interrupted cutover publication/);
  interrupt.mock.restore();
  // The committed initial transaction is ready to publish even if the legacy file changes.
  fs.writeFileSync(legacy, '{ invalid JSON');
  const store = openStore(directory, assert.fail);
  try {
    assert.deepEqual(store.state, snapshot(initial));
  } finally {
    store.close(true);
  }
  assert.deepEqual(fs.readdirSync(directory).sort(), [
    '.workspaces-sqlite-other1', 'workspaces.json', 'workspaces.sqlite', 'workspaces.sqlite.cutover',
  ]);
  assert.equal(fs.readFileSync(legacy, 'utf8'), '{ invalid JSON');
  assert.equal(fs.readFileSync(path.join(unrelated, 'keep'), 'utf8'), 'unrelated');
});

test('a reserved stage can resume before SQLite creates its first file', t => {
  const directory = profile(t);
  const legacy = path.join(directory, 'workspaces.json');
  fs.writeFileSync(legacy, JSON.stringify(freshState()));
  const link = fs.linkSync;
  const interrupt = t.mock.method(fs, 'linkSync', (source, destination) => {
    link(source, destination);
    if (destination === path.join(directory, 'workspaces.sqlite.pending')) throw new Error('Interrupted reservation');
  });
  assert.throws(() => openStore(directory, assert.fail), /Interrupted reservation/);
  interrupt.mock.restore();
  const stage = fs.readFileSync(path.join(directory, 'workspaces.sqlite.pending'), 'utf8');
  assert.deepEqual(fs.readdirSync(path.join(directory, stage)), ['workspaces.sqlite.cutover']);
  const keep = path.join(directory, stage, 'keep');
  fs.writeFileSync(keep, 'unrelated');
  const current = freshState();
  fs.writeFileSync(legacy, JSON.stringify(current));
  const store = openStore(directory, assert.fail);
  try {
    assert.deepEqual(store.state, current);
  } finally {
    store.close(true);
  }
  assert.deepEqual(fs.readdirSync(path.join(directory, stage)), ['keep']);
  assert.equal(fs.readFileSync(keep, 'utf8'), 'unrelated');
});

test('an interrupted initial transaction can be retried before cutover', t => {
  const directory = profile(t);
  const initial = freshState();
  const legacy = path.join(directory, 'workspaces.json');
  fs.writeFileSync(legacy, JSON.stringify(initial));
  const child = spawnSync(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'COMMIT') process.exit(71);
      return exec.call(this, sql);
    };
    require(process.argv[1]).openStore(process.argv[2], require('node:assert/strict').fail);
  `, require.resolve('../src/storage.cjs'), directory], { encoding: 'utf8' });
  assert.equal(child.status, 71, child.error?.message ?? child.stderr);
  const stage = fs.readdirSync(directory).find(name => name.startsWith('.workspaces-sqlite-'));
  assert.ok(fs.existsSync(path.join(directory, stage, 'workspaces.sqlite-journal')));
  const current = { ...initial, searchEngine: 'bing' };
  fs.writeFileSync(legacy, JSON.stringify(current));
  const store = openStore(directory, assert.fail);
  try {
    assert.deepEqual(store.state, current);
  } finally {
    store.close(true);
  }
  assert.deepEqual(fs.readdirSync(directory).sort(), ['workspaces.json', 'workspaces.sqlite', 'workspaces.sqlite.cutover']);
});

test('cutover preserves an unrelated file that appears at the database destination', t => {
  const directory = profile(t);
  const filename = path.join(directory, 'workspaces.sqlite');
  const link = fs.linkSync;
  const collision = t.mock.method(fs, 'linkSync', (source, destination) => {
    if (destination === filename) fs.writeFileSync(filename, 'unrelated file', { flag: 'wx' });
    link(source, destination);
  });
  assert.throws(() => openStore(directory, freshState), { code: 'EEXIST' });
  collision.mock.restore();
  assert.throws(() => openStore(directory, assert.fail), /conflicts with staged cutover/);
  assert.equal(fs.readFileSync(filename, 'utf8'), 'unrelated file');
});

test('a failed SQLite commit rolls back workspace and preference changes together', t => {
  const directory = profile(t);
  const initial = freshState();
  const [personal, work] = initial.workspaces;
  const store = openStore(directory, () => initial);
  const next = { ...initial, searchEngine: 'bing', workspaces: [work, { ...personal, name: 'Home' }] };
  try {
    const invalid = { ...next, workspaces: [work] };
    assert.throws(() => store.save(invalid), /Invalid workspace metadata/);
    inspect(directory, db => {
      db.exec(`CREATE TRIGGER break_commit AFTER UPDATE OF active_workspace_id ON restore_state
        BEGIN UPDATE workspaces SET active_tab_id = '${work.active}' WHERE id = '${personal.id}'; END`);
    });
    assert.throws(() => store.save(next), /FOREIGN KEY constraint failed/);
    inspect(directory, db => {
      assert.deepEqual(db.prepare('SELECT name FROM workspaces ORDER BY position').all().map(row => row.name),
        ['Personal', 'Work']);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tabs').get().count, 2);
      assert.equal(db.prepare("SELECT value FROM preferences WHERE key = 'searchEngine'").get().value, 'google');
      db.exec('DROP TRIGGER break_commit');
    });
    store.save(next);
  } finally {
    store.close();
  }
  const reopened = openStore(directory, assert.fail);
  try {
    assert.equal(reopened.unclean, true);
    assert.deepEqual(reopened.state, next);
  } finally {
    reopened.close(true);
  }
});

test('protected paths survive migration and saves while decryption is temporarily unavailable', t => {
  const directory = profile(t);
  const initial = freshState();
  const tab = initial.workspaces[0].tabs[0];
  const url = 'https://docs.example.test/guide/chapter';
  const data = Buffer.from('synthetic opaque bytes');
  const available = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      assert.equal(value, url);
      return data;
    },
    decryptString(value) {
      assert.deepEqual(value, data);
      return url;
    },
  };
  const unavailable = {
    isEncryptionAvailable: () => true,
    decryptString() { throw new Error('Temporary OS failure'); },
  };
  tab.url = url + '?query=private#hidden';
  const legacy = snapshot(initial, available);
  fs.writeFileSync(path.join(directory, 'workspaces.json'), JSON.stringify(legacy));
  const store = openStore(directory, assert.fail, unavailable);
  try {
    assert.equal(store.state.workspaces[0].tabs[0].url, 'https://docs.example.test/');
    store.state.workspaces[0].tabs[0].url += '?view=grid#top';
    store.save({ ...store.state, searchEngine: 'bing' });
  } finally {
    store.close(true);
  }

  inspect(directory, db => {
    assert.equal(db.prepare('SELECT path_ciphertext FROM tabs WHERE id = ?').get(tab.id).path_ciphertext,
      data.toString('base64'));
  });
  assert.equal(fs.readFileSync(path.join(directory, 'workspaces.sqlite')).includes('/guide/chapter'), false);
  const reopened = openStore(directory, assert.fail, available);
  try {
    assert.equal(reopened.state.workspaces[0].tabs[0].url, url);
    assert.equal(reopened.state.searchEngine, 'bing');
    reopened.state.workspaces[0].tabs[0].url = 'https://other.example.test/';
    reopened.save(reopened.state);
  } finally {
    reopened.close(true);
  }
  inspect(directory, db => {
    const row = db.prepare('SELECT origin, path_ciphertext FROM tabs WHERE id = ?').get(tab.id);
    assert.equal(row.origin, 'https://other.example.test/');
    assert.equal(row.path_ciphertext, null);
  });
});

test('window state is atomic, persists across unclean exits, and is validated on startup', t => {
  const directory = profile(t);
  const bounds = { x: -800, y: 40, width: 900, height: 620, maximized: true };
  const store = openStore(directory, freshState);
  try {
    store.saveWindow(bounds);
    assert.throws(() => store.saveWindow({ ...bounds, width: 0 }), /Invalid window metadata/);
    assert.throws(() => store.saveWindow({ ...bounds, maximized: 1 }), /Invalid window metadata/);
  } finally {
    store.close();
  }
  const reopened = openStore(directory, assert.fail);
  try {
    assert.deepEqual(reopened.windowState, bounds);
    assert.equal(reopened.unclean, true);
  } finally {
    reopened.close(true);
  }
  inspect(directory, db => db.exec('UPDATE restore_state SET window_width = NULL'));
  assert.throws(() => openStore(directory, assert.fail), /Invalid window metadata/);
  inspect(directory, db => assert.equal(db.prepare('SELECT clean_exit FROM restore_state').get().clean_exit, 1));
});

test('invalid legacy metadata does not create a database or alter the legacy file', t => {
  const directory = profile(t);
  const legacy = path.join(directory, 'workspaces.json');
  const original = '{"workspaces":[]}';
  fs.writeFileSync(legacy, original);
  assert.throws(() => openStore(directory, assert.fail), /Invalid workspace metadata/);
  assert.deepEqual(fs.readdirSync(directory), ['workspaces.json']);
  assert.equal(fs.readFileSync(legacy, 'utf8'), original);
});

test('empty, corrupt and unknown databases fail closed even with valid legacy data', async t => {
  for (const [name, corrupt] of Object.entries({
    empty: filename => fs.truncateSync(filename, 0),
    corrupt: filename => fs.writeFileSync(filename, 'garbage'),
    unknown: (_filename, directory) => inspect(directory, db => db.exec('PRAGMA user_version = 99')),
    origin: (_filename, directory) => inspect(directory, db => db.exec("UPDATE tabs SET origin = 'https://example.test/private'")),
  })) {
    await t.test(name, st => {
      const directory = profile(st);
      openStore(directory, freshState).close(true);
      const filename = path.join(directory, 'workspaces.sqlite');
      corrupt(filename, directory);
      const legacy = path.join(directory, 'workspaces.json');
      const original = JSON.stringify(freshState());
      fs.writeFileSync(legacy, original);
      const before = fs.readFileSync(filename);
      assert.throws(() => openStore(directory, assert.fail));
      assert.deepEqual(fs.readFileSync(filename), before);
      assert.equal(fs.readFileSync(legacy, 'utf8'), original);
    });
  }
});

test('library rows survive snapshot replacement and archive, and purge only when their workspace is removed', t => {
  const directory = profile(t);
  const initial = freshState();
  const [personal, work] = initial.workspaces;
  work.id = 'a' + work.id.slice(1);
  const store = openStore(directory, () => initial);
  const { library } = store;
  const visitURL = 'https://example.test/';
  const downloadId = randomUUID();
  try {
    const visit = library.visit(work.id, visitURL);
    const bookmark = library.bookmark(work.id, visitURL, 'Reading');
    const permission = library.setPermission(work.id, 'https://example.test', 'camera', 'allow');
    const download = library.download(work.id, { id: downloadId, path: '', status: 'completed', time: 123 });
    assert.equal(library.remove(personal.id, 'history', visit.id), false);
    assert.equal(library.lookup(work.id.toUpperCase(), 'history', visit.id), undefined);

    store.save({ ...initial, workspaces: [{ ...work, archived: true, name: 'Archive' }, personal] });
    assert.deepEqual(library.list(work.id, 'history', 0, 10), [visit]);
    assert.deepEqual(library.list(work.id, 'bookmarks', 0, 10), [bookmark]);
    assert.deepEqual(library.list(work.id, 'permissions', 0, 10), [permission]);
    assert.deepEqual(library.list(work.id, 'downloads', 0, 10), [download]);
    const survivor = library.visit(personal.id, visitURL);
    const afterRemoval = { ...initial, workspaces: [personal] };
    const exec = DatabaseSync.prototype.exec;
    const failCommit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (sql === 'COMMIT') throw new Error('Simulated failed commit');
      return exec.call(this, sql);
    });
    try {
      assert.throws(() => store.save(afterRemoval), /Simulated failed commit/);
    } finally {
      failCommit.mock.restore();
    }
    assert.deepEqual(library.lookup(work.id, 'history', visit.id), visit);
    store.save(afterRemoval);
    assert.deepEqual(library.list(personal.id, 'history', 0, 10), [survivor]);
    assert.equal(library.visit(work.id, visitURL), undefined);
    inspect(directory, db => {
      for (const table of ['history', 'bookmarks', 'permissions', 'downloads']) {
        assert.equal(db.prepare(`SELECT 1 FROM ${table} WHERE workspace_id = ?`).get(work.id), undefined);
      }
    });
  } finally {
    store.close(true);
  }
});

test('upgrades installed and staged version one profiles without changing workspace, tab or restore state', async t => {
  for (const staged of [false, true]) {
    await t.test(staged ? 'staged' : 'installed', st => {
      const directory = profile(st);
      const original = makeVersionOne(directory, { staged });
      fs.writeFileSync(path.join(directory, 'workspaces.json'), '{ invalid legacy JSON');
      const upgraded = openStore(directory, assert.fail);
      try {
        assert.deepEqual(upgraded.state, original);
        assert.deepEqual(upgraded.appearance, defaultAppearance);
        assert.deepEqual(upgraded.personalization(original.active), defaults());
        assert.deepEqual(upgraded.windowState, { x: -16, y: 32, width: 900, height: 700, maximized: true });
        assert.equal(upgraded.unclean, true);
        assert.deepEqual(upgraded.library.list(original.active, 'history', 0, 10), []);
        assert.equal(upgraded.library.visit(original.active.toLowerCase(), 'https://example.test'), undefined);
        assert.ok(upgraded.library.visit(original.active, 'https://example.test'));
      } finally {
        upgraded.close(true);
      }
      inspect(directory, db => {
        assert.equal(db.prepare('PRAGMA user_version').get().user_version, 6);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      });
      assert.deepEqual(fs.readdirSync(directory).sort(), ['workspaces.json', 'workspaces.sqlite', 'workspaces.sqlite.cutover']);
    });
  }
});

test('version two migration preserves populated workspace library and restore data', async t => {
  for (const staged of [false, true]) {
    await t.test(staged ? 'staged with a reservation' : 'installed', st => {
      const directory = profile(st);
      const original = makeVersionOne(directory, { staged });
      const location = staged ? path.join(directory, '.workspaces-sqlite-Abcd12') : directory;
      const owner = original.active;
      const url = 'https://example.test/';
      const records = inspect(location, db => {
        db.exec(`BEGIN; ${librarySchema.join(';')}; PRAGMA user_version = 2; COMMIT;`);
        const library = createLibrary(db);
        return {
          history: library.visit(owner, url),
          bookmarks: library.bookmark(owner, url, 'Reading'),
          downloads: library.download(owner, { id: randomUUID(), path: '', status: 'completed', time: 321 }),
          permissions: library.setPermission(owner, 'https://example.test', 'camera', 'allow'),
        };
      });
      assert.ok(Object.values(records).every(Boolean));
      if (staged) {
        fs.renameSync(path.join(directory, 'workspaces.sqlite.cutover'), path.join(directory, 'workspaces.sqlite.pending'));
      } else {
        const filename = path.join(directory, 'workspaces.sqlite');
        inspect(directory, db => db.prepare('UPDATE history SET workspace_id = ?').run(owner.toLowerCase()));
        const invalid = fs.readFileSync(filename);
        assert.throws(() => openStore(directory, assert.fail), /Invalid library workspace reference/);
        assert.deepEqual(fs.readFileSync(filename), invalid);
        inspect(directory, db => db.prepare('UPDATE history SET workspace_id = ?').run(owner));

        const before = fs.readFileSync(filename);
        const exec = DatabaseSync.prototype.exec;
        const failCommit = st.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
          if (sql === 'COMMIT') throw new Error('Simulated version two upgrade failure');
          return exec.call(this, sql);
        });
        try {
          assert.throws(() => openStore(directory, assert.fail), /Simulated version two upgrade failure/);
        } finally {
          failCommit.mock.restore();
        }
        assert.deepEqual(fs.readFileSync(filename), before);
      }
      const upgraded = openStore(directory, assert.fail);
      try {
        assert.deepEqual(upgraded.appearance, defaultAppearance);
        assert.deepEqual(upgraded.personalization(owner), defaults());
        assert.deepEqual(upgraded.state, original);
        assert.deepEqual(upgraded.windowState, { x: -16, y: 32, width: 900, height: 700, maximized: true });
        assert.equal(upgraded.unclean, true);
        for (const [section, record] of Object.entries(records)) {
          assert.deepEqual(upgraded.library.list(owner, section, 0, 10), [record]);
        }
      } finally {
        upgraded.close(true);
      }
      inspect(directory, db => {
        assert.equal(db.prepare('PRAGMA user_version').get().user_version, 6);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      });
      assert.deepEqual(fs.readdirSync(directory).sort(), ['workspaces.sqlite', 'workspaces.sqlite.cutover']);
    });
  }
});

test('a version three upgrade is atomic and preserves custom appearance and workspace data', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const state = { ...store.state, searchEngine: 'bing' };
  const appearance = { ...defaultAppearance, theme: 'plum', accent: 'amber', quickLinks: false };
  const bounds = { x: 1, y: 2, width: 900, height: 700, maximized: false };
  let bookmark;
  try {
    store.save(state);
    store.saveAppearance(appearance);
    store.saveWindow(bounds);
    bookmark = store.library.bookmark(state.active, 'https://example.test/', 'Reading');
  } finally {
    store.close(true);
  }
  inspect(directory, db => db.exec(`BEGIN; DROP TABLE workspace_wallpapers; DROP TABLE workspace_personalization; DROP TABLE tab_organization;
    PRAGMA user_version = 3; COMMIT;`));

  const filename = path.join(directory, 'workspaces.sqlite');
  const before = fs.readFileSync(filename);
  const exec = DatabaseSync.prototype.exec;
  const failCommit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql === 'COMMIT') throw new Error('Simulated version three upgrade failure');
    return exec.call(this, sql);
  });
  try {
    assert.throws(() => openStore(directory, assert.fail), /Simulated version three upgrade failure/);
  } finally {
    failCommit.mock.restore();
  }
  assert.deepEqual(fs.readFileSync(filename), before);

  const upgraded = openStore(directory, assert.fail);
  try {
    assert.deepEqual(upgraded.state, state);
    assert.deepEqual(upgraded.appearance, appearance);
    assert.deepEqual(upgraded.personalization(state.active), defaults());
    assert.deepEqual(upgraded.windowState, bounds);
    assert.deepEqual(upgraded.library.list(state.active, 'bookmarks', 0, 1), [bookmark]);
    assert.equal(upgraded.unclean, false);
  } finally {
    upgraded.close(true);
  }
  inspect(directory, db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 6);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
});

test('version four migration preserves workspace organization', t => {
  const directory = profile(t);
  const store = openStore(directory, freshState);
  const [personal, work] = store.state.workspaces;
  const state = { ...store.state, workspaces: [{ ...personal, vertical: true }, work] };
  try {
    store.save(state);
  } finally {
    store.close(true);
  }
  inspect(directory, db => db.exec('BEGIN; DROP TABLE workspace_wallpapers; DROP TABLE workspace_personalization; PRAGMA user_version = 4; COMMIT;'));
  const upgraded = openStore(directory, assert.fail);
  try {
    assert.deepEqual(upgraded.state, state);
    assert.deepEqual(upgraded.personalization(personal.id), defaults());
  } finally {
    upgraded.close(true);
  }
  inspect(directory, db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 6);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
});

test('an invalid version one profile is untouched and a failed upgrade rolls back its new schema', t => {
  const directory = profile(t);
  const original = makeVersionOne(directory);
  const filename = path.join(directory, 'workspaces.sqlite');
  inspect(directory, db => db.exec('UPDATE restore_state SET window_width = NULL'));
  const invalid = fs.readFileSync(filename);
  assert.throws(() => openStore(directory, assert.fail), /Invalid window metadata/);
  assert.deepEqual(fs.readFileSync(filename), invalid);
  inspect(directory, db => db.exec('UPDATE restore_state SET window_width = 900, clean_exit = 1'));

  const beforeMigration = fs.readFileSync(filename);
  const exec = DatabaseSync.prototype.exec;
  const failCommit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql === 'COMMIT') throw new Error('Simulated failed migration');
    return exec.call(this, sql);
  });
  try {
    assert.throws(() => openStore(directory, assert.fail), /Simulated failed migration/);
  } finally {
    failCommit.mock.restore();
  }
  assert.deepEqual(fs.readFileSync(filename), beforeMigration);
  const store = openStore(directory, assert.fail);
  try {
    assert.deepEqual(store.state, original);
    assert.equal(store.unclean, false);
  } finally {
    store.close(true);
  }
});

test('library filtering scopes literal matches to one workspace before paging', t => {
  const store = openStore(profile(t), freshState);
  try {
    const [a, b] = store.state.workspaces;
    const { library } = store;
    const one = library.bookmark(a.id, 'https://one.example/', 'Read 100%');
    library.bookmark(a.id, 'https://two.example/', 'Notes');
    library.bookmark(b.id, 'https://three.example/', 'Read 100%');
    assert.deepEqual(library.list(a.id, 'bookmarks', 0, 1, '100%'), [one]);
    assert.deepEqual(library.list(a.id, 'bookmarks', 0, 10, 'ONE.EXAMPLE'), [one]);
    assert.deepEqual(library.list(a.id, 'bookmarks', 0, 10, "'"), []);
    library.visit(a.id, 'https://one.example/');
    assert.deepEqual(library.list(a.id, 'history', 0, 5, 'missing'), []);
  } finally {
    store.close(true);
  }
});

test('library persists origins and protected paths, scopes permissions, and interrupts unfinished downloads on restart', t => {
  const directory = profile(t);
  const plainURL = 'https://example.test/guide/chapter';
  const filePath = path.join(directory, 'private-file.pdf');
  const secrets = new Map();
  const pathStorage = {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const opaque = Buffer.from(randomUUID());
      secrets.set(opaque.toString('base64'), text);
      return opaque;
    },
    decryptString(bytes) {
      return secrets.get(bytes.toString('base64'));
    },
  };
  const store = openStore(directory, freshState, pathStorage);
  const [personal, work] = store.state.workspaces;
  const { library } = store;
  const origin = 'https://example.test';
  const downloadId = 'a' + randomUUID().slice(1);
  const activeDownload = { id: downloadId, path: filePath, status: 'progressing', time: 200 };
  const completedDownload = { id: randomUUID(), path: filePath, status: 'completed', time: 100 };
  let bookmark;
  try {
    const ordinary = library.visit(personal.id, plainURL + '?query=private#hidden');
    const sensitive = library.visit(personal.id, origin + '/reset-password?token=private');
    assert.equal(ordinary.url, plainURL);
    assert.equal(sensitive.url, origin + '/');
    assert.ok(Number.isSafeInteger(ordinary.time));
    assert.deepEqual(library.list(personal.id, 'history', 0, 1), [sensitive]);
    assert.deepEqual(library.list(personal.id, 'history', 1, 1), [ordinary]);
    assert.deepEqual(library.list(personal.id, 'history', -1, 1), []);
    assert.deepEqual(library.list(personal.id, 'unknown', 0, 1), []);
    assert.equal(library.visit(personal.id, 'about:blank'), undefined);
    assert.equal(library.visit(personal.id, 'https://user:pass@example.test/'), undefined);
    bookmark = library.bookmark(work.id, plainURL + '?query=private#hidden', '');
    assert.equal(library.lookup(personal.id, 'bookmarks', bookmark.id), undefined);
    assert.deepEqual(library.lookup(work.id, 'bookmarks', bookmark.id), bookmark);

    assert.equal(library.setPermission(personal.id, origin + '/private', 'camera', 'allow'), undefined);
    assert.equal(library.setPermission(personal.id, origin, 'clipboard', 'allow'), undefined);
    assert.equal(library.setPermission(personal.id, origin, 'camera', 'prompt'), undefined);
    const allow = library.setPermission(personal.id, origin, 'camera', 'allow');
    assert.equal(library.permission(work.id, origin, 'camera'), undefined);
    const block = library.setPermission(personal.id, origin, 'camera', 'block');
    assert.deepEqual(block, { ...allow, decision: 'block' });
    assert.equal(library.remove(work.id, 'permissions', block.id), false);
    assert.equal(library.permission(personal.id, origin, 'camera'), 'block');
    assert.equal(library.remove(personal.id, 'permissions', block.id), true);
    assert.equal(library.permission(personal.id, origin, 'camera'), undefined);

    assert.deepEqual(library.download(personal.id, { ...activeDownload, path: '', time: 190 }),
      { ...activeDownload, path: '', time: 190 });
    assert.deepEqual(library.download(personal.id, activeDownload), activeDownload);
    assert.deepEqual(library.download(personal.id, completedDownload), completedDownload);
    assert.equal(library.download(work.id, { ...activeDownload, status: 'cancelled' }), undefined);
    assert.equal(library.download(personal.id, { ...activeDownload, id: downloadId.toUpperCase() }), undefined);
    assert.equal(library.remove(personal.id, 'downloads', downloadId), false);
    assert.deepEqual(library.list(personal.id, 'downloads', 0, 10), [activeDownload, completedDownload]);
  } finally {
    store.close();
  }

  const disk = fs.readFileSync(path.join(directory, 'workspaces.sqlite'));
  for (const value of ['/guide/chapter', 'reset-password', 'query=private', '#hidden', 'token=private', filePath, 'private-file.pdf']) {
    assert.equal(disk.includes(value), false, value);
  }
  const reopened = openStore(directory, assert.fail, pathStorage);
  try {
    assert.deepEqual(reopened.library.lookup(work.id, 'bookmarks', bookmark.id), bookmark);
    assert.deepEqual(reopened.library.list(personal.id, 'downloads', 0, 10),
      [{ ...activeDownload, status: 'interrupted' }, completedDownload]);
    assert.equal(reopened.library.remove(personal.id, 'downloads', downloadId), true);
    const other = reopened.library.visit(work.id, origin);
    reopened.library.clearHistory(personal.id);
    assert.deepEqual(reopened.library.list(personal.id, 'history', 0, 10), []);
    assert.deepEqual(reopened.library.list(work.id, 'history', 0, 10), [other]);
  } finally {
    reopened.close(true);
  }

  const unavailable = openStore(directory, assert.fail);
  try {
    assert.deepEqual(unavailable.library.lookup(work.id, 'bookmarks', bookmark.id), { ...bookmark, url: origin + '/' });
    assert.deepEqual(unavailable.library.list(personal.id, 'downloads', 0, 10), [{ ...completedDownload, path: '' }]);
    assert.deepEqual(unavailable.library.download(work.id, activeDownload), { ...activeDownload, path: '' });
    inspect(directory, db => {
      assert.equal(db.prepare('SELECT path_ciphertext FROM downloads WHERE id = ?').get(downloadId).path_ciphertext, null);
    });
  } finally {
    unavailable.close(true);
  }
});

test('workspace wallpaper upgrades v5, survives saves and restart, and clears independently', t => {
  const directory = profile(t);
  let store = openStore(directory, freshState);
  const [a, b] = store.state.workspaces;
  const gif = Uint8Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  store.close();
  inspect(directory, db => db.exec('DROP TABLE workspace_wallpapers; PRAGMA user_version = 5;'));
  store = openStore(directory, freshState);
  try {
    assert.equal(store.wallpaper(a.id), null);
    assert.throws(() => store.savePersonalization(a.id, defaults(), undefined, new Uint8Array(99)), /wallpaper/);
    store.savePersonalization(a.id, { ...defaults(), live: true }, undefined, gif);
    store.savePersonalization(a.id, defaults());
    store.save({ ...store.state, active: b.id });
    store.close();
    store = openStore(directory, freshState);
    assert.deepEqual(store.wallpaper(a.id), gif);
    assert.equal(store.wallpaper(b.id), null);
    assert.equal(store.wallpaper(a.id.toUpperCase()), null);
    store.savePersonalization(a.id, defaults(), undefined, null);
    assert.equal(store.wallpaper(a.id), null);
  } finally { store.close(); }
});
