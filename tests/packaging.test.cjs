const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { configuration, inventory, publish } = require('../scripts/windows/build.cjs');
const { createUpdater, eligible, upgradeCode, versionNumber } = require('../src/windows-update.cjs');
const { canRun, newWorkspace } = require('../src/core.cjs');

const config = { version: '1.9.9', packaged: true, publisher: 'A'.repeat(40) };
const next = {
  version: '1.10.0', name: 'OMNID', manufacturer: 'OMNID', family: upgradeCode,
  platform: 'x64', valid: true, timestamped: true, publisher: config.publisher, digest: 'B'.repeat(64),
};
const file = 'C:\\update files\\omnid (1).msi';
const win = { isDestroyed: () => false };

test('release requires explicit signing configuration, unsigned mode ignores credentials', () => {
  const options = { OMNID_SIGNER: config.publisher, OMNID_TIMESTAMP: 'https://example.test/stamp' };
  assert.deepEqual(configuration('--unsigned', options), {});
  assert.throws(() => configuration('--release', {}), /OMNID_SIGNER/);
  assert.throws(() => configuration('--release', { ...options, OMNID_TIMESTAMP: 'file:///x' }));
  assert.throws(() => configuration('--release', { ...options, OMNID_SIGNER: '*' }));
  assert.throws(() => configuration('--prod', options));
  assert.equal(configuration('--release', options).publisher, config.publisher);
});

test('signed publication leaves no partial output after a checksum write failure and can retry', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-publish-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const dist = path.join(temp, 'dist');
  const installer = path.join(temp, 'setup.msi');
  const name = 'OMNID-1.10.0-x64.msi';
  const output = path.join(dist, name);
  const previousName = 'OMNID-1.9.9-x64.msi';
  const previous = path.join(dist, previousName);
  const payload = Buffer.from('Mock signed MSI');
  const digest = createHash('sha256').update(payload).digest('hex');
  fs.mkdirSync(dist);
  fs.writeFileSync(installer, payload);
  fs.writeFileSync(previous, 'Previous release');
  fs.writeFileSync(previous + '.sha256', 'Previous checksum');

  const writeFile = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target, _data, options) => {
    assert.equal(path.basename(target), name + '.sha256');
    writeFile(target, 'Partial checksum', options);
    throw Object.assign(Error('Simulated checksum write failure'), { code: 'ENOSPC' });
  }, { times: 1 });

  assert.throws(() => publish(installer, output, true), { code: 'ENOSPC' });
  assert.deepEqual(fs.readdirSync(dist).sort(), [previousName, previousName + '.sha256']);
  assert.equal(publish(installer, output, true), digest);
  assert.deepEqual(fs.readFileSync(output), payload);
  assert.equal(fs.readFileSync(output + '.sha256', 'utf8'), digest + '  ' + name + '\n');
  assert.deepEqual(fs.readdirSync(dist).sort(), [name, name + '.sha256', previousName, previousName + '.sha256']);
  assert.equal(fs.readFileSync(previous, 'utf8'), 'Previous release');
  assert.equal(fs.readFileSync(previous + '.sha256', 'utf8'), 'Previous checksum');
});

test('signed publication preserves a destination created after the initial output check', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-publish-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const installer = path.join(temp, 'setup.msi');
  const name = 'OMNID-1.10.0-x64.msi';
  fs.writeFileSync(installer, 'Mock signed MSI');

  for (const suffix of ['', '.sha256']) {
    const dist = fs.mkdtempSync(path.join(temp, 'dist-'));
    const output = path.join(dist, name);
    const competing = output + suffix;
    const writeFile = fs.writeFileSync;
    const writeMock = t.mock.method(fs, 'writeFileSync', (...args) => {
      writeFile(...args);
      writeFile(competing, 'Competing output', { flag: 'wx' });
    }, { times: 1 });

    try {
      assert.throws(() => publish(installer, output, true), { code: 'EEXIST' });
      assert.deepEqual(fs.readdirSync(dist), [name + suffix]);
      assert.equal(fs.readFileSync(competing, 'utf8'), 'Competing output');
    } finally {
      writeMock.mock.restore();
    }
  }
});

test('package sources match the allowlist and contain both runtime notices', { skip: process.platform !== 'win32' }, () => {
  const files = inventory();
  const dir = path.join(__dirname, '../src');
  const expected = fs.readdirSync(dir, { recursive: true }).filter(f => fs.statSync(path.join(dir, f)).isFile());
  for (const f of expected) assert.ok(files.has('resources/app/src/' + f.replaceAll('\\', '/')), f);
  for (const f of ['LICENSE', 'LICENSES.chromium.html', 'OMNID.exe', 'locales/en-US.pak']) assert.ok(files.has(f));
  for (const [key, source] of files) {
    assert.doesNotMatch(key, /(^|\/)(\.|node_modules|tests|scripts|workspaces|default_app|\.env)/i);
    assert.ok(fs.statSync(source).isFile());
  }
});

test('MSI updates require an exact timestamped publisher, family, x64 and numeric increase', () => {
  assert.equal(versionNumber('255.255.65535'), 4294967295);
  assert.equal(eligible(next, config), true);
  for (const version of [null, '0.1.0', '1.9.9', '256.1.0', '2.256.0', '2.0.65536', '2.0.0.1', '02.0.0', '2.0.0-beta']) {
    assert.equal(eligible({ ...next, version }, config), false);
  }
  for (const change of [{ valid: false }, { timestamped: false }, { publisher: 'C'.repeat(40) },
    { platform: 'arm64' }, { digest: '' }, { family: 'other' }, { manufacturer: 'Other' }, { name: 'Other' }]) {
    assert.equal(eligible({ ...next, ...change }, config), false);
  }
});

test('renderer cannot supply an installer path and development builds never show a picker', async () => {
  const workspace = newWorkspace('Test', 0);
  const state = { active: workspace.id, workspaces: [workspace] };
  assert.equal(canRun(state, 'chooseUpdate'), true);
  assert.equal(canRun(state, 'chooseUpdate', file), false);
  assert.equal(canRun(state, 'chooseUpdate', { path: file }), false);
  for (const change of [{ packaged: false }, { publisher: undefined }, { publisher: '*' }]) {
    const updater = createUpdater({ ...config, ...change }, {});
    assert.equal(updater.info().updates, false);
    assert.equal(await updater.choose(win), 'unavailable');
  }
});

test('updates are single-flight, default to cancel, and hand off the exact approved digest once after clean exit', async () => {
  let proceed;
  const received = [];
  let warned = 0;
  const dialog = {
    showOpenDialog: () => ({ filePaths: [file] }),
    showMessageBox: optionsDialog,
    showErrorBox: () => warned++,
  };
  function optionsDialog(owner, options) {
    assert.equal(owner, win);
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    return { response: 1 };
  }
  const updater = createUpdater(config, dialog, () => new Promise(resolve => { proceed = resolve; }), data => received.push(data));
  const first = updater.choose(win);
  assert.equal(await updater.choose(win), 'unavailable');
  proceed(next);
  assert.equal(await first, 'queued');
  assert.equal(await updater.choose(win), 'unavailable');
  assert.equal(updater.info().queued, true);
  assert.deepEqual(received, []);
  updater.onQuit(false);
  assert.equal(warned, 1);
  assert.deepEqual(received, []);
  const second = updater.choose(win);
  await Promise.resolve();
  proceed(next);
  assert.equal(await second, 'queued');
  updater.onQuit(true);
  updater.onQuit(true);
  assert.deepEqual(received, [{ file, digest: next.digest, publisher: config.publisher }]);
});

test('cancelled, unsigned, wrong-publisher, stale, network and failed selections never reach handoff', async () => {
  for (const [choice, verify, expected] of [
    [{ canceled: true }, null, 'cancelled'],
    [{ filePaths: [file] }, () => next, 'cancelled'],
    [{ filePaths: ['\\\\server\\share\\update.msi'] }, null, 'rejected'],
    [{ filePaths: ['C:\\bad.msi.exe'] }, null, 'rejected'],
    [{ filePaths: [file] }, () => ({ ...next, valid: false }), 'rejected'],
    [{ filePaths: [file] }, () => ({ ...next, publisher: 'F'.repeat(40) }), 'rejected'],
    [{ filePaths: [file] }, () => ({ ...next, version: '1.9.8' }), 'rejected'],
    [{ filePaths: [file] }, () => { throw Error('Invalid signature'); }, 'rejected'],
  ]) {
    const updater = createUpdater(config, {
      showOpenDialog: () => choice, showMessageBox: () => ({ response: 0 }),
    }, verify, () => assert.fail('Unexpected installer'));
    assert.equal(await updater.choose(win), expected);
    updater.onQuit(true);
    assert.equal(updater.info().queued, false);
  }
});
