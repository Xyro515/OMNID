const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFilter, openProfiles } = require('../src/privacy.cjs');
const { canRun, newWorkspace } = require('../src/core.cjs');

test('filter matches domains on label boundaries, never main frames, and scopes exceptions', () => {
  const a = createFilter(), b = createFilter();
  const site = 'https://docs.example';
  const request = (filter, url, resourceType = 'image') => filter.block(site, url, resourceType);
  assert.equal(request(a, 'https://ad.doubleclick.net/p'), true);
  assert.equal(request(a, 'https://notdoubleclick.net/p'), false);
  assert.equal(request(a, 'https://doubleclick.net/p', 'mainFrame'), false);
  assert.equal(a.status(site).count, 1);
  a.allow(site, true);
  assert.equal(request(a, 'https://doubleclick.net/p'), false);
  assert.equal(request(b, 'https://doubleclick.net/p'), true);
  a.allow(site, false);
  assert.equal(request(a, 'https://doubleclick.net/p'), true);
});

test('profiles preserve the default root and reject invalid selections and malformed records', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-profiles-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profiles = openProfiles(root);
  assert.equal(profiles.directory, root);
  assert.throws(() => profiles.add('   '));
  const id = profiles.add('School');
  assert.throws(() => profiles.add('school'));
  assert.throws(() => profiles.select('../escape'));
  profiles.select(id);
  const second = openProfiles(root);
  assert.equal(second.directory, path.join(root, 'Profiles', id));
  assert.equal(second.current, id);
  second.select('default');
  assert.equal(openProfiles(root).directory, root);
  fs.writeFileSync(path.join(root, 'profiles.json'), '{}');
  assert.throws(() => openProfiles(root));
});

test('privacy commands require the current owner and exact parameters', () => {
  const a = newWorkspace('A'), b = newWorkspace('B');
  const state = { active: a.id, workspaces: [a,b] };
  const arg = { workspaceId: a.id, range: 'hour', categories: ['history'] };
  assert.equal(canRun(state, 'cleanPreview', arg), true);
  for (const change of [{range:'week'}, {workspaceId:b.id}, {extra:true}, {categories:['tabs']},
    {categories:['permissions']}, {categories:[]}, {categories:['history','history']}]) {
    assert.equal(canRun(state, 'cleanPreview', { ...arg, ...change }), false);
  }
});

test('cleaner preserves older visits, sibling workspaces, files and active transfers, and rolls back changed previews', t => {
  const { openStore } = require('../src/storage.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-clean-'));
  const a = newWorkspace('Personal'), b = newWorkspace('Work');
  const store = openStore(root, () => ({ active:a.id, searchEngine:'google', workspaces:[a,b] }));
  t.after(() => { store.close(true); fs.rmSync(root, { recursive:true, force:true }); });
  const lib = store.library;
  const file = path.join(root, 'saved.txt');
  fs.writeFileSync(file, 'keep');
  const visit = lib.visit(a.id, 'https://example.org/');
  lib.visit(b.id, 'https://example.org/');
  const since = visit.time + 1;
  const list = section => lib.list(a.id, section, 0, 10);
  lib.download(a.id, { id: require('node:crypto').randomUUID(), path:file, status:'completed', time:since });
  lib.download(a.id, { id: require('node:crypto').randomUUID(), path:file, status:'progressing', time:since });
  const preview = lib.previewCleanup(a.id, ['history','downloads'], since, since);
  assert.deepEqual(preview.counts, {history:0, downloads:1});
  preview.apply();
  assert.equal(list('history').length, 1);
  assert.equal(list('downloads').length, 1);
  assert.equal(fs.readFileSync(file,'utf8'), 'keep');
  const stale = lib.previewCleanup(a.id, ['history','permissions'], 0, Date.now());
  lib.setPermission(a.id, 'https://example.org', 'notifications', 'block');
  assert.throws(() => stale.apply());
  assert.equal(list('history').length, 1);
  assert.equal(lib.list(b.id, 'history', 0, 10).length, 1);
});
