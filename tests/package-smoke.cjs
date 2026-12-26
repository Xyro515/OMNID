// Inspect and extract a local test build. No Windows Installer actions, registration, or real profiles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { once } = require('node:events');
const { newWorkspace } = require('../src/core.cjs');
const { openStore } = require('../src/storage.cjs');
const { inventory } = require('../scripts/windows/build.cjs');
const { powershell, readCandidate, upgradeCode } = require('../src/windows-update.cjs');
const { name, version, main } = require('../package.json');

const base = path.join(__dirname, '..', 'dist');
const msi = path.join(base, 'OMNID-' + version + '-x64-unsigned.msi');
const run = (exe, ...args) => execFileSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 90000 }).trimEnd();
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function extract(temp) {
  assert.equal(fs.readFileSync(msi + '.sha256', 'utf8'), hash(msi) + '  ' + path.basename(msi) + '\n');
  const tool = path.join(temp, 'reader.exe');
  run(path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    '/nologo', '/out:' + tool, path.join(__dirname, 'MsiReader.cs'));
  const query = sql => run(tool, msi, sql).split(/\r?\n/).map(line => line.split('\t'));
  const props = Object.fromEntries(query('SELECT * FROM Property'));
  assert.equal(props.ProductVersion, version);
  assert.equal(props.ProductName, 'OMNID');
  assert.equal(props.UpgradeCode, upgradeCode);
  assert.equal(props.ALLUSERS, undefined);
  assert.equal(run(tool, msi, 'summary').split(';')[0], 'x64');
  const [[cabinet]] = query('SELECT Cabinet FROM Media');
  assert.match(cabinet, /^#[\w.]+$/);
  const cab = path.join(temp, 'payload.cab');
  run(tool, msi, "SELECT Data FROM _Streams WHERE Name = '" + cabinet.slice(1) + "'", cab);
  const files = query('SELECT File, Component_, FileName FROM File');
  const components = new Map(query('SELECT Component, Directory_ FROM Component'));
  const dirs = new Map(query('SELECT * FROM Directory').map(([id, parent, dir]) => [id, [parent, dir]]));
  const expected = inventory();
  expected.set('resources/app/package.json', null);
  expected.set('OMNID.ico', null);
  const mapping = new Map();
  for (const [id, component, filename] of files) {
    assert.match(id, /^F[a-f0-9]{32}$/);
    const parts = [filename.split('|').at(-1)];
    let key = components.get(component);
    while (key !== 'LocalAppDataFolder') {
      assert.ok(parts.length < 10);
      const [parent, dir] = dirs.get(key);
      parts.unshift(dir.split('|').at(-1));
      key = parent;
    }
    assert.deepEqual(parts.splice(0, 2), ['Programs', 'OMNID']);
    mapping.set(id, parts.join('/'));
  }
  assert.equal(mapping.size, expected.size);
  assert.deepEqual(new Set(mapping.values()), new Set(expected.keys()));
  const raw = path.join(temp, 'raw');
  const app = path.join(temp, 'Extracted OMNID');
  fs.mkdirSync(raw);
  run(path.join(process.env.SystemRoot, 'System32/expand.exe'), cab, '-F:*', raw);
  assert.deepEqual(new Set(fs.readdirSync(raw)), new Set(mapping.keys()));
  for (const [id, relative] of mapping) {
    const output = path.join(app, relative);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.renameSync(path.join(raw, id), output);
    if (expected.get(relative)) assert.equal(hash(output), hash(expected.get(relative)), relative);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app, 'resources/app/package.json'), 'utf8')), { name, version, main });
  assert.equal(fs.readFileSync(path.join(app, 'OMNID.ico')).readUInt16LE(4), 5);
  console.log('Verified MSI, cabinet and ' + mapping.size + ' extracted files.');
  return path.join(app, 'OMNID.exe');
}

async function launch(exe, profile, hits, expected) {
  const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, ['--user-data-dir=' + profile, '--disable-background-networking'], {
    env, cwd: path.dirname(exe), stdio: ['ignore', 'ignore', 'pipe'],
  });
  let diagnostics = '';
  child.stderr.on('data', bytes => { diagnostics = (diagnostics + bytes).slice(-300); });
  const exited = once(child, 'exit');
  try {
    for (let n = 0; n < 200 && child.exitCode === null && !hits.length; ++n) await wait(100);
    assert.deepEqual(hits, [expected], 'Unexpected request or launch failed. Exit ' + child.exitCode + ' ' + diagnostics);
    await wait(700);
    const result = run(powershell, '-NoProfile', '-NonInteractive', '-Command',
      '$p=Get-Process -Id ' + child.pid + '; if ($p.ProcessName -eq "OMNID" -and $p.CloseMainWindow()) { "closing" }');
    assert.equal(result, 'closing');
    for (let n = 0; n < 150 && child.exitCode === null; ++n) await wait(100);
    assert.equal(child.exitCode, 0);
  } finally {
    if (child.exitCode === null) child.kill();
    await exited;
  }
}

async function smoke() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-package-'));
  const hits = [];
  let owner;
  const server = http.createServer((req, res) => {
    if (req.url === '/site.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>');
    }
    if (req.url !== '/') return res.writeHead(404).end();
    hits.push(req.headers.cookie || '');
    res.writeHead(200, {
      'Set-Cookie': 'test=' + owner + '; Max-Age=3600; Path=/',
      'Content-Type': 'text/html', 'Cache-Control': 'no-store',
    });
    res.end('<title>Package test</title><link rel="icon" href="/site.svg"><p>Local session fixture</p>');
  });
  try {
    const exe = extract(temp);
    await assert.rejects(readCandidate(msi, 'A'.repeat(40)), error =>
      error.code === 1 && error.stderr.includes('required timestamped publisher signature'));
    console.log('Windows rejected the unsigned candidate.');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port + '/';
    const profile = path.join(temp, 'Test profile');
    fs.mkdirSync(profile);
    const workspaces = [newWorkspace('A'), newWorkspace('B', 1)];
    for (const workspace of workspaces) workspace.tabs[0].url = origin;
    const fresh = () => ({ active: workspaces[0].id, searchEngine: 'google', workspaces });
    const ids = workspaces.map(w => [w.id, w.active]);
    for (const [index, cookie] of [[0, ''], [1, ''], [0, 'test=A'], [1, 'test=B']]) {
      const store = openStore(profile, fresh);
      const state = store.state;
      assert.equal(store.unclean, false);
      assert.deepEqual(state.workspaces.map(w => [w.id, w.active]), ids);
      state.active = workspaces[index].id;
      store.save(state);
      store.close(true);
      owner = workspaces[index].name;
      hits.length = 0;
      await launch(exe, profile, hits, cookie);
      const thumbnails = fs.readFileSync(path.join(profile, 'tab-icons.bin'));
      assert.ok(thumbnails.length > 0 && !thumbnails.includes(origin), 'Expected protected site thumbnails');
      console.log('Packaged launch passed for ' + owner + (cookie ? ' with persistent cookies' : ' with an empty partition'));
    }
  } finally {
    server.close();
    assert.equal(path.dirname(temp), path.resolve(os.tmpdir()));
    assert.match(path.basename(temp), /^omnid-package-[\w-]+$/);
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8 });
  }
}

smoke().catch(error => {
  console.error(error.message.slice(0, 500));
  process.exitCode = 1;
});
