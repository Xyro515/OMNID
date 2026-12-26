// Build only. The sole invocation of the setup executable extracts to a temporary file.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { build, publish, stage } = require('./build.cjs');
const { version } = require('../../package.json');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const msi = build('--unsigned');
const dist = path.dirname(msi);
const dir = fs.mkdtempSync(path.join(dist, '.setup-'));
try {
  const payload = path.join(dir, 'app');
  stage(payload, {});
  const source = path.join(dir, 'Setup.cs');
  const exe = path.join(dir, 'Setup.exe');
  const extracted = path.join(dir, 'extracted.msi');
  const digest = hash(msi);
  fs.writeFileSync(source, fs.readFileSync(path.join(__dirname, 'Setup.cs'), 'utf8')
    .replaceAll('APP_VERSION', version).replace('MSI_HASH', digest.toUpperCase()));
  execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    ['/nologo', '/platform:x64', '/target:winexe', '/out:' + exe, '/win32icon:' + path.join(payload, 'OMNID.ico'),
      '/resource:' + msi + ',omnid.msi', source], { windowsHide: true, stdio: 'inherit' });
  execFileSync(exe, ['--extract', extracted], { windowsHide: true, timeout: 60000 });
  assert.equal(hash(extracted), digest);
  const output = path.join(dist, 'OMNID-' + version + '-x64-setup-unsigned.exe');
  const portable = path.join(dist, 'OMNID-' + version + '-x64-portable');
  if (fs.existsSync(portable)) {
    // Never replace an existing application directory.
    for (const entry of fs.readdirSync(payload, { recursive: true })) {
      if (fs.statSync(path.join(payload, entry)).isFile()) {
        assert.equal(hash(path.join(payload, entry)), hash(path.join(portable, entry)), 'Existing portable build differs: ' + entry);
      }
    }
  } else fs.renameSync(payload, portable);
  publish(exe, output, false);
  console.log('Verified embedded MSI and wrote', output, 'and', path.join(portable, 'OMNID.exe'));
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}
