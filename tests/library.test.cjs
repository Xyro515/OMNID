const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { newWorkspace, canRun } = require('../src/core.cjs');

test('library commands require an exact current owner, known fields and a supported action', () => {
  const a = newWorkspace('A'), b = newWorkspace('B');
  const state = { active: a.id, workspaces: [a, b] };
  const url = 'https://site.test/';
  const site = { tabId: a.active, origin: 'https://site.test', permission: 'camera', decision: 'allow' };
  const valid = (cmd, arg) => canRun(state, cmd, { workspaceId: a.id, ...arg });
  for (const [cmd, arg] of Object.entries({
    library: { section: 'history', offset: 0 },
    saveBookmark: { tabId: a.active, url, folder: 'Read' },
    openEntry: { section: 'bookmarks', id: a.active },
    removeEntry: { section: 'permissions', id: a.active },
    clearHistory: {}, cancelDownload: { id: a.active }, setPermission: site,
  })) {
    assert.equal(valid(cmd, arg), true, cmd);
    assert.equal(valid(cmd, { ...arg, workspaceId: b.id }), false);
    assert.equal(valid(cmd, { ...arg, path: 'private' }), false);
    assert.equal(canRun(state, cmd, null), false);
  }
  for (const diff of [{ origin: 'http://insecure.test' }, { origin: url }, { origin: 'null' },
    { decision: true }, { tabId: b.active }, { permission: 'display-capture' }]) {
    assert.equal(valid('setPermission', { ...site, ...diff }), false);
  }
  assert.equal(valid('library', { section: 'history', offset: -1 }), false);
  assert.equal(valid('library', { section: 'bookmarks', offset: 0, filter: 'Travel' }), true);
  assert.equal(valid('library', { section: 'history', offset: 0, filter: {} }), false);
  assert.equal(valid('openEntry', { section: 'downloads', id: a.active }), false);
  assert.equal(valid('saveBookmark', { tabId: a.active, url: url + '?code=test', folder: '' }), false);
});

const { createServices } = require('../src/services.cjs');

function fixture(options = {}) {
  const a = newWorkspace('A'), b = newWorkspace('B');
  const origin = 'https://site.test';
  const grants = new Set();
  const downloads = [];
  let current;
  const services = createServices({
    library: {
      permission: (owner, site, permission) =>
        owner === a.id && site === origin && grants.has(permission) ? 'allow' : undefined,
      download: (owner, record) => {
        if (options.locked) throw Error('test write conflict');
        return downloads.push({ owner, ...record });
      },
    },
    currentPage: workspace => workspace === a ? current : undefined,
    owns: (w, page) => !options.detached && page === current && w === a,
    chooseFile: (workspace, name, site) => {
      assert.equal(name, 'file.txt');
      options.onChoose?.(workspace, site);
      return require('node:path').resolve('file.txt');
    },
    failed: () => { if (!options.locked) assert.fail('unexpected error'); },
    changed: () => {},
  });
  const session = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(fn) { this.check = fn; },
    setPermissionRequestHandler(fn) { this.request = fn; },
    setDevicePermissionHandler(fn) { this.device = fn; },
    setDisplayMediaRequestHandler(fn) { this.display = fn; },
  });
  current = Object.assign(new EventEmitter(), { getURL: () => origin + '/page', mainFrame: { origin }, session });
  services.install(session, a);
  return { a, b, page: current, session, origin, services, grants, downloads };
}

test('website Copy requires a focused active top document with a gesture and never grants reads', async () => {
  const { page, session, origin } = fixture();
  const details = { requestingUrl: page.getURL(), isMainFrame: true };
  const request = (permission, change = {}) =>
    new Promise(resolve => session.request(page, permission, resolve, { ...details, ...change }));
  const write = 'clipboard-sanitized-write';
  page.isDestroyed = () => false;
  page.isFocused = () => true;
  page.executeJavaScriptInIsolatedWorld = async () => true;
  assert.equal(await request(write), true);
  assert.equal(await request('clipboard-read'), false);
  assert.equal(await request('deprecated-sync-clipboard-read'), false);
  assert.equal(await request(write, { isMainFrame: false }), false);
  assert.equal(await request(write, { requestingUrl: 'https://other.test/' }), false);
  assert.equal(session.check(page, write, origin, details), false);
  page.executeJavaScriptInIsolatedWorld = async () => false;
  assert.equal(await request(write), false);
  page.executeJavaScriptInIsolatedWorld = async () => { page.isFocused = () => false; return true; };
  assert.equal(await request(write), false);
});

test('permission grants require the same top frame, origin and active owner on check and request', () => {
  const { a, page, session, origin, grants, services } = fixture();
  const details = { requestingUrl: page.getURL(), isMainFrame: true, mediaTypes: ['audio', 'video'] };
  function request(name, extra = {}, contents = page) {
    let granted;
    session.request(contents, name, value => { granted = value; }, { ...details, ...extra });
    return granted;
  }
  assert.equal(request('notifications'), false);
  grants.add('notifications');
  assert.equal(request('notifications'), true);
  assert.equal(session.check(null, 'notifications', origin, {}), true);
  assert.equal(session.check(null, 'notifications', 'https://other.test', {}), false);
  assert.equal(request('notifications', { isMainFrame: false }), false);
  assert.equal(request('notifications', { requestingUrl: 'https://other.test/' }), false);
  assert.equal(request('notifications', {}, { ...page }), false);
  grants.add('camera');
  assert.equal(request('media'), false);
  assert.equal(session.check(page, 'media', origin, { ...details, mediaType: 'video' }), true);
  assert.equal(session.check(page, 'media', origin, { ...details, mediaType: 'audio' }), false);
  grants.add('microphone');
  assert.equal(request('media', { isMainFrame: false }), false);
  assert.equal(services.hasMediaAccess(page), false);
  assert.equal(request('media'), true);
  assert.equal(services.hasMediaAccess(page), true);
  page.emit('did-fail-provisional-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', origin + '/failed', true);
  assert.equal(services.hasMediaAccess(page), true);
  assert.equal(request('media', { mediaTypes: ['unknown'] }), false);
  assert.equal(request('display-capture'), false);
  assert.equal(session.device(), false);
  session.display({}, result => assert.deepEqual(result, {}));
  grants.add('geolocation');
  assert.equal(request('geolocation'), true);
  assert.equal(session.check(page, 'geolocation', origin, { ...details, embeddingOrigin: origin }), true);
  assert.equal(session.check(page, 'geolocation', origin, { ...details, embeddingOrigin: 'https://other.test' }), false);
  assert.equal(session.check(page, 'geolocation', origin, { ...details, isMainFrame: false, embeddingOrigin: origin }), false);
  a.archived = true;
  assert.equal(request('geolocation'), false);
  page.emit('destroyed');
  assert.equal(services.hasMediaAccess(page), false);
  assert.equal(page.listenerCount('did-navigate'), 0);
});

test('downloads retain their owner and accept cancellation only for that owner', () => {
  const prompts = [];
  const { a, b, page, session, services, downloads } = fixture({
    onChoose: (workspace, site) => prompts.push([workspace.id, site]),
  });
  let prevented = 0;
  const event = { preventDefault() { prevented++; } };
  const item = Object.assign(new EventEmitter(), {
    getURL: () => 'https://site.test/download?private',
    getFilename: () => '../file.txt',
    setSavePath() {},
    cancel() { this.emit('done', {}, 'cancelled'); },
  });
  session.emit('will-download', event, item, {});
  assert.equal(prevented, 1);
  assert.equal(downloads.length, 0);
  session.emit('will-download', event, item, page);
  assert.deepEqual(prompts, [[a.id, 'https://site.test']]);
  assert.equal(downloads[0].status, 'progressing');
  assert.equal(services.busy(a.id), true);
  assert.equal(services.cancel(b.id, downloads[0].id), false);
  assert.equal(services.cancel(a.id, downloads[0].id), true);
  assert.equal(downloads[1].status, 'cancelled');
  assert.equal(downloads[1].owner, a.id);
  assert.equal(services.busy(a.id), false);
});

function attemptDownload(session, contents, url, initiator) {
  const result = { prevented: false, path: undefined };
  const item = Object.assign(new EventEmitter(), {
    getURL: () => url,
    getFilename: () => 'file.txt',
    setSavePath(target) { result.path = target; },
    ...(initiator === undefined ? {} : { getInitiatorOrigin: () => initiator }),
  });
  session.emit('will-download', { preventDefault() { result.prevented = true; } }, item, contents);
  return result;
}

test('same-origin HTTP(S) blobs use the canonical origin in the download consent prompt', () => {
  for (const [url, origin] of [
    ['blob:https://SITE.test:443/file-id', 'https://site.test'],
    ['blob:http://localhost:8123/file-id', 'http://localhost:8123'],
  ]) {
    const prompts = [];
    const { a, page, session, downloads } = fixture({
      onChoose: (workspace, site) => prompts.push([workspace.id, site]),
    });
    page.mainFrame.origin = origin;
    const result = attemptDownload(session, page, url, origin);
    assert.equal(result.prevented, false, url);
    assert.deepEqual(prompts, [[a.id, origin]]);
    assert.ok(result.path);
    assert.equal(downloads[0].owner, a.id);
    assert.equal(downloads[0].status, 'progressing');
  }
});

test('blobs without matching non-opaque origins and owned contents never reach consent', () => {
  const { page, session, origin, downloads } = fixture({ onChoose: () => assert.fail('unexpected consent') });
  const blob = 'blob:https://site.test/file-id';
  for (const [url, initiator, frameOrigin, contents] of [
    ['blob:null/file-id', 'null', 'null', page],
    ['blob:file:///file-id', 'null', 'null', page],
    ['blob:https://user@site.test/file-id', origin, origin, page],
    ['blob:https://other.test/file-id', origin, origin, page],
    [blob, undefined, origin, page],
    [blob, '', origin, page],
    [blob, null, origin, page],
    [blob, 'null', origin, page],
    [blob, 'https://other.test', origin, page],
    [blob, origin, undefined, page],
    [blob, origin, 'null', page],
    [blob, origin, 'https://other.test', page],
    [blob, origin, origin, { ...page }],
  ]) {
    page.mainFrame.origin = frameOrigin;
    const result = attemptDownload(session, contents, url, initiator);
    assert.equal(result.prevented, true, `${url}, ${initiator}, ${frameOrigin}`);
    assert.equal(result.path, undefined);
  }
  assert.equal(downloads.length, 0);
});

test('ownership is checked again after download consent', () => {
  for (const blob of [false, true]) {
    const options = { onChoose: () => { options.detached = true; } };
    const { page, session, origin, downloads } = fixture(options);
    const result = attemptDownload(session, page, (blob ? 'blob:' : '') + origin + '/file', origin);
    assert.equal(options.detached, true, 'consent prompt was reached');
    assert.deepEqual(result, { prevented: true, path: undefined });
    assert.deepEqual(downloads, []);
  }
});

test('the next read can retry a failed completion write without keeping an active download', () => {
  const options = {};
  const { a, b, page, session, services, downloads } = fixture(options);
  const item = Object.assign(new EventEmitter(), {
    getURL: () => 'https://site.test/file',
    getFilename: () => 'file.txt',
    setSavePath() {},
  });
  session.emit('will-download', {}, item, page);
  options.locked = true;
  item.emit('done', {}, 'completed');
  assert.equal(services.busy(a.id), false);
  assert.equal(downloads[0].status, 'progressing');
  options.locked = false;
  services.flushDownloads(b.id);
  assert.equal(downloads.length, 1);
  services.flushDownloads(a.id);
  assert.equal(downloads[1].id, downloads[0].id);
  assert.equal(downloads[1].status, 'completed');
  services.flushDownloads(a.id);
  assert.equal(downloads.length, 2);
});
