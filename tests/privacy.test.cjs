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
test('Shield separates modes, reloads workspace choices and leaves video content available', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-shield-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const file = path.join(root,'rules.json');
  const a = createFilter(file), site = 'https://www.youtube.com';
  assert.equal(a.block(site, site+'/api/stats/ads?x=1','xhr'), true);
  assert.equal(a.block(site, site+'/youtubei/v1/player','xhr'), false);
  assert.equal(a.block(site, 'https://r1.googlevideo.com/videoplayback','media'), false);
  assert.equal(a.block(site, 'https://notyoutube.com/api/stats/ads','xhr'), false);
  assert.equal(a.block(site, 'https://metrics.hotjar.io/track','xhr'), false);
  a.mode('strict');
  assert.equal(a.block(site, 'https://metrics.hotjar.io/track','xhr'), true);
  assert.equal(a.block(site, 'https://ads.doubleclick.net','popup'), true);
  a.allow(site,true);
  const restored = createFilter(file);
  assert.equal(restored.status(site).mode,'strict');
  assert.equal(restored.block(site, 'https://ads.doubleclick.net','popup'), false);
  assert.equal(restored.status(site).count,0);
  assert.equal(createFilter().status(site).excepted,false);
  assert.throws(() => restored.mode('bad'));
  assert.ok(!fs.readFileSync(file,'utf8').includes('youtube'));
  restored.mode('off');
  assert.equal(restored.block('https://a.test','https://ad.doubleclick.net','script'),false);
});

test('Shield scopes cosmetic rules and redirect protection to the current page', () => {
  const page = new (require('node:events').EventEmitter)();
  const shield = createFilter();
  let site = 'https://www.youtube.com', cancelled = 0;
  const styles = [];
  page.getURL = () => site;
  page.insertCSS = async css => styles.push(css);
  shield.attach(page);
  page.emit('dom-ready');
  assert.match(styles[0], /ytd-ad-slot-renderer/);
  assert.doesNotMatch(styles[0], /(^|,)video[,{]/);
  const redirect = url => page.emit('will-redirect', {
    isMainFrame: true, url, preventDefault() { cancelled++; },
  });
  redirect('https://www.youtube.com/watch?v=example');
  assert.equal(cancelled, 0);
  redirect('https://ad.doubleclick.net/redirect');
  assert.equal(cancelled, 1);
  shield.allow(site, true);
  redirect('https://ad.doubleclick.net/redirect');
  assert.equal(cancelled, 1);
  page.emit('dom-ready');
  site = 'https://youtube.com.example.org';
  page.emit('dom-ready');
  assert.equal(styles.length, 1);
  shield.mode('strict');
  page.emit('dom-ready');
  assert.match(styles[1], /adsbygoogle/);
  assert.doesNotMatch(styles[1], /ytd-/);
});

test('Shield only fetches opted-in domain data and rejects unsafe or oversized replacements', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shield-refresh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'rules.json');
  let calls = 0, body = 'doubleclick.net\nnew.ads.test';
  const download = async (url, options) => {
    calls++;
    assert.equal(new URL(url).host, 'raw.githubusercontent.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return new Response(body);
  };
  const a = createFilter(file, download);
  await a.refresh();
  assert.equal(calls, 0);
  await a.auto(true);
  await a.refresh();
  assert.equal(calls, 1);
  const hit = f => f.block('https://example.test', 'https://new.ads.test/path', 'script');
  assert.ok(hit(a));
  for (body of ['doubleclick.net\n<script>', 'doubleclick.net\n' + 'a'.repeat(65536)]) {
    const saved = JSON.parse(fs.readFileSync(file));
    fs.writeFileSync(file, JSON.stringify({ ...saved, updated: 0 }));
    const retry = createFilter(file, download);
    await retry.refresh();
    assert.ok(hit(retry));
  }
  await a.auto(false);
  assert.equal(hit(a), false);
  a.remove();
  assert.equal(fs.existsSync(file), false);
});
