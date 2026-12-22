const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { newTab, newWorkspace, snapshot } = require('../src/core.cjs');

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

function inspect(directory, query) {
  const db = new DatabaseSync(path.join(directory, 'workspaces.sqlite'));
  try {
    return query(db);
  } finally {
    db.close();
  }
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
