const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const source = path.join(__dirname, '..', 'scripts', 'windows', 'Msi.cs');
const upgradeCode = '{939DB219-4685-416B-9488-77D084CA45DE}';

function run(exe, args) {
  const result = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.trimEnd();
}

const reader = fs.readFileSync(path.join(__dirname, 'MsiReader.cs'), 'utf8');

function cabinetFiles(cabinet) {
  assert.equal(cabinet.toString('ascii', 0, 4), 'MSCF');
  assert.equal(cabinet.readUInt32LE(8), cabinet.length);
  assert.equal(cabinet.readUInt16LE(30) & 3, 0);
  let offset = cabinet.readUInt32LE(16);
  const entries = [];
  for (let i = 0; i < cabinet.readUInt16LE(28); i++) {
    const size = cabinet.readUInt32LE(offset);
    const end = cabinet.indexOf(0, offset + 16);
    assert.notEqual(end, -1);
    entries.push([cabinet.toString('ascii', offset + 16, end), size]);
    offset = end + 1;
  }
  return entries;
}

test('Windows MSI preserves payload paths and authors per-user upgrade tables', {
  skip: process.platform !== 'win32',
}, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid msi test-'));
  try {
    const csc = path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const generator = path.join(temp, 'Msi.exe');
    const inspect = path.join(temp, 'Reader.exe');
    const inspectSource = path.join(temp, 'Reader.cs');
    run(csc, ['/nologo', '/langversion:5', '/out:' + generator, source]);
    fs.writeFileSync(inspectSource, reader);
    run(csc, ['/nologo', '/langversion:5', '/out:' + inspect, inspectSource]);

    const stage = path.join(temp, 'stage with spaces');
    const payload = new Map([
      ['OMNID.exe', 'synthetic app'],
      ['OMNID.ico', Buffer.from([0, 0, 1, 0, 0, 0])],
      ['LICENSE.txt', 'synthetic license'],
      ['resources/nested space/data file.txt', 'nested content'],
      ['resources/café [資料].txt', 'Unicode filename'],
    ]);
    for (const [name, data] of payload) {
      const file = path.join(stage, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    const first = path.join(temp, 'first version.msi');
    const second = path.join(temp, 'second version.msi');
    const repeat = path.join(temp, 'first repeated.msi');
    run(generator, [stage, first, '1.2.3', upgradeCode]);
    fs.writeFileSync(path.join(stage, 'added.txt'), 'a second-version file');
    run(generator, [stage, second, '2.0.0', upgradeCode]);
    run(generator, [stage, repeat, '1.2.3', upgradeCode.toLowerCase()]);

    const rows = (msi, sql) => {
      const result = run(inspect, [msi, sql]);
      return result ? result.split(/\r?\n/).map((line) => line.split('\t')) : [];
    };
    const query = (sql) => rows(first, sql);
    const props = (msi) => Object.fromEntries(rows(msi, 'SELECT * FROM Property'));
    const firstProps = props(first);
    assert.equal(firstProps.ProductName, 'OMNID');
    assert.equal(firstProps.Manufacturer, 'OMNID');
    assert.equal(firstProps.ProductVersion, '1.2.3');
    assert.equal(firstProps.UpgradeCode, upgradeCode);
    assert.equal(firstProps.ARPPRODUCTICON, 'OMNID.ico');
    assert.equal(firstProps.ALLUSERS, undefined);
    assert.match(firstProps.ProductCode, /^\{[0-9A-F-]{36}\}$/);
    assert.equal(firstProps.ProductCode, props(repeat).ProductCode);
    assert.notEqual(firstProps.ProductCode, props(second).ProductCode);
    assert.equal(props(second).ProductVersion, '2.0.0');
    const [platform, packageCode, installerVersion, wordCount] = run(inspect, [first, 'summary']).split(/\r?\n/);
    assert.equal(platform, 'x64;1033');
    assert.match(packageCode, /^\{[0-9A-F-]{36}\}$/);
    for (const other of [second, repeat]) {
      assert.notEqual(packageCode, run(inspect, [other, 'summary']).split(/\r?\n/)[1]);
    }
    assert.ok(Number(installerVersion) >= 200);
    assert.equal(Number(wordCount) & 10, 10);

    const dirs = new Map(query('SELECT * FROM Directory').map(([key, parent, name]) => [key, [parent, name]]));
    const longName = (name) => name.split('|').at(-1);
    function resolveDir(key) {
      if (key === 'LocalAppDataFolder') return [];
      const [parent, name] = dirs.get(key);
      return [...resolveDir(parent), longName(name)];
    }
    assert.equal(dirs.get('LocalAppDataFolder')[0], 'TARGETDIR');
    const components = (msi) => new Map(rows(msi, 'SELECT * FROM Component').map(([key, ...value]) => [key, value]));
    const firstComponents = components(first);
    const secondComponents = components(second);
    assert.equal(firstComponents.size, payload.size);
    const anchors = new Map(query('SELECT Registry, Root, `Key`, Component_ FROM Registry')
      .map(([key, root, registryPath, component]) => [key, [root, registryPath, component]]));
    for (const [key, component] of firstComponents) {
      assert.deepEqual(secondComponents.get(key), component);
      const [, , flags, , keyPath] = component;
      assert.equal(Number(flags) & 260, 260);
      assert.deepEqual(anchors.get(keyPath), ['1', 'Software\\OMNID\\Installer\\' + upgradeCode, key]);
    }
    const featureComponents = new Map(query('SELECT Component_, Feature_ FROM FeatureComponents'));
    assert.deepEqual(featureComponents, new Map([...firstComponents.keys()].map((key) => [key, 'Main'])));

    const files = query('SELECT File, Component_, FileName, FileSize, Sequence FROM File ORDER BY Sequence');
    const actual = new Map();
    files.forEach(([key, component, name, size, sequence], index) => {
      assert.equal(Number(sequence), index + 1);
      const [, dir] = firstComponents.get(component);
      const [programs, app, ...subdirs] = resolveDir(dir);
      assert.deepEqual([programs, app], ['Programs', 'OMNID']);
      actual.set([...subdirs, longName(name)].join('/'), Number(size));
    });
    assert.deepEqual(actual, new Map([...payload].map(([name, data]) => [name, Buffer.byteLength(data)])));
    const [[lastSequence, media]] = query('SELECT LastSequence, Cabinet FROM Media');
    assert.equal(Number(lastSequence), files.length);
    assert.match(media, /^#[A-Za-z0-9.]+$/);
    const cabPath = path.join(temp, 'payload.cab');
    run(inspect, [first, "SELECT Data FROM _Streams WHERE Name = '" + media.slice(1) + "'", cabPath]);
    assert.deepEqual(cabinetFiles(fs.readFileSync(cabPath)), files.map(([key, , , size]) => [key, Number(size)]));

    const iconPath = path.join(temp, 'icon.ico');
    run(inspect, [first, "SELECT Data FROM Icon WHERE Name = 'OMNID.ico'", iconPath]);
    assert.deepEqual(fs.readFileSync(iconPath), payload.get('OMNID.ico'));
    const [[shortcutDir, target]] = query('SELECT Directory_, Target FROM Shortcut');
    assert.equal(shortcutDir, 'ProgramMenuFolder');
    const [exeKey] = files.find(([, , name]) => longName(name) === 'OMNID.exe');
    assert.equal(target, '[#' + exeKey + ']');

    for (const [msi, version] of [[first, '1.2.3'], [second, '2.0.0']]) {
      const related = rows(msi, 'SELECT UpgradeCode, VersionMin, VersionMax, Attributes, ActionProperty FROM Upgrade');
      assert.equal(related.length, 2);
      const older = related.find(([, , max]) => max === version);
      const newer = related.find(([, min]) => min === version);
      assert.ok(older && newer);
      assert.equal(older[0], upgradeCode);
      assert.equal(newer[0], upgradeCode);
      assert.equal(Number(older[3]) & 514, 0);
      assert.equal(Number(newer[3]) & 258, 2);
      for (const [, , , , property] of related) {
        assert.ok(props(msi).SecureCustomProperties.split(';').includes(property));
      }
      assert.ok(rows(msi, 'SELECT Condition FROM LaunchCondition').some(([condition]) => condition === 'NOT ' + newer[4]));
    }
    const execute = Object.fromEntries(query('SELECT Action, Sequence FROM InstallExecuteSequence'));
    assert.ok(Number(execute.FindRelatedProducts) < Number(execute.LaunchConditions));
    assert.equal(Number(execute.RemoveExistingProducts), Number(execute.InstallInitialize) + 1);
    assert.ok(Number(execute.RemoveExistingProducts) < Number(execute.ProcessComponents));
    assert.ok(query('SELECT Condition FROM LaunchCondition').flat().includes('NOT ALLUSERS'));
    const admin = query('SELECT Action FROM AdminExecuteSequence ORDER BY Sequence').flat();
    assert.deepEqual(admin.slice(-4), ['InstallInitialize', 'InstallAdminPackage', 'InstallFiles', 'InstallFinalize']);
    const tables = query('SELECT Name FROM _Tables').flat();
    for (const name of ['CustomAction', 'RemoveFile', 'RemoveRegistry']) assert.ok(!tables.includes(name));

    const invalid = path.join(temp, 'invalid.msi');
    for (const args of [
      [stage, invalid, '256.0.0', upgradeCode],
      [stage, invalid, '1.2.3.4', upgradeCode],
      [stage, invalid, '1.2.3', upgradeCode.slice(1, -1)],
      [stage, invalid, '1.2.3', upgradeCode, 'extra'],
      ['relative-stage', invalid, '1.2.3', upgradeCode],
      [stage, 'relative-output.msi', '1.2.3', upgradeCode],
      [stage, first, '1.2.3', upgradeCode],
    ]) {
      assert.equal(spawnSync(generator, args, { windowsHide: true }).status, 1);
      assert.ok(!fs.existsSync(invalid));
    }
    assert.equal(props(first).ProductCode, firstProps.ProductCode);
    fs.symlinkSync(path.join(stage, 'resources'), path.join(stage, 'junction'), 'junction');
    const rejected = spawnSync(generator, [stage, invalid, '1.2.3', upgradeCode], { encoding: 'utf8', windowsHide: true });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /reparse point/i);
    assert.ok(!fs.existsSync(invalid));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
