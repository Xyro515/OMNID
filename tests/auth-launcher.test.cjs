const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { createRequire } = require('node:module');
const { restore } = require('../src/core.cjs');

test('the manual sign-in launcher seeds an isolated profile once and respects the profile lock', () => {
  const file = require.resolve('../scripts/phase00-auth.cjs');
  const run = compileFunction(fs.readFileSync(file, 'utf8'), ['require', 'process']);
  const root = path.resolve('synthetic-profile-root');
  const profile = path.join(root, 'Identity Browser Phase 00');
  const metadata = path.join(profile, 'workspaces.json');
  const paths = {};
  let seeded, pending, locked = false, starts = 0, quits = 0, interrupted = true, databaseFile;
  const app = {
    setPath: (name, value) => { paths[name] = value; },
    requestSingleInstanceLock: () => !locked,
    quit: () => { quits++; },
  };
  const disk = {
    mkdirSync: dir => assert.equal(dir, profile),
    existsSync: target => (target === metadata && !!seeded)
      || target === databaseFile,
    writeFileSync: (target, data, options) => {
      assert.notEqual(target, metadata, 'partial writes must not reach the active file');
      assert.equal(path.dirname(target), profile);
      assert.equal(options.flag, 'wx');
      assert.equal(options.flush, true);
      assert.equal(seeded, undefined);
      if (interrupted) throw Error('simulated interruption');
      pending = { target, data };
    },
    renameSync: (source, target) => {
      assert.equal(source, pending.target);
      assert.equal(target, metadata);
      seeded = pending.data;
    },
  };
  const load = createRequire(file);
  function launch() {
    run(id => {
      if (id === 'electron') return { app };
      if (id === 'node:fs') return disk;
      if (id === '../src/main.cjs') { starts++; return; }
      return load(id);
    }, { env: { LOCALAPPDATA: root } });
  }
  assert.throws(launch, /simulated interruption/);
  assert.equal(seeded, undefined);
  interrupted = false;
  launch();
  assert.deepEqual(paths, { userData: profile, sessionData: profile });
  const state = restore(JSON.parse(seeded));
  assert.equal(state.active, state.workspaces[0].id);
  assert.deepEqual(state.workspaces.map(w => w.name), ['Personal', 'Work']);
  for (const workspace of state.workspaces) {
    assert.equal(workspace.active, workspace.tabs[0].id);
    assert.deepEqual(workspace.tabs.map(t => t.url), ['https://accounts.google.com/', 'https://chatgpt.com/']);
  }
  launch();
  databaseFile = path.join(profile, 'workspaces.sqlite');
  seeded = undefined;
  launch();
  assert.equal(seeded, undefined);
  databaseFile += '.cutover';
  launch();
  assert.equal(seeded, undefined);
  databaseFile = path.join(profile, 'workspaces.sqlite.pending');
  launch();
  assert.equal(seeded, undefined);
  locked = true;
  launch();
  assert.equal(starts, 5);
  assert.equal(quits, 1);
});

test('Phase 03 uses a separate profile before starting the browser, without seeding provider tabs', () => {
  const file = require.resolve('../scripts/phase03-auth.cjs');
  const run = compileFunction(fs.readFileSync(file, 'utf8'), ['require', 'process']);
  const root = path.resolve('phase03-fixture');
  const profile = path.join(root, 'OMNID Phase 03');
  const paths = {};
  const app = { setPath(name, value) { paths[name] = value; } };
  let starts = 0;
  run(id => {
    if (id === 'electron') return { app };
    if (id === 'node:path') return path;
    if (id === 'node:fs') return { mkdirSync: dir => assert.equal(dir, profile) };
    assert.equal(id, '../src/main.cjs');
    assert.deepEqual(paths, { userData: profile, sessionData: profile });
    starts++;
  }, { env: { LOCALAPPDATA: root } });
  assert.equal(starts, 1);
});
