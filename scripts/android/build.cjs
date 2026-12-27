// Local preview only. Nothing is downloaded, installed on a device or signed with a production key.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { publish } = require('../windows/build.cjs');
const { powershell } = require('../../src/windows-update.cjs');
const { version } = require('../../package.json');
const root = path.resolve(__dirname, '../..');
const android = path.join(root, 'android');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk');
const platform = path.join(sdk, 'platforms/android-36/android.jar');
const tools = path.join(sdk, 'build-tools/36.0.0');
const tool = name => path.join(tools, name + '.exe');
const java = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name + '.exe') : name + '.exe';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-android-'));
const run = (command, args, env = {}) => execFileSync(command, args, {
  cwd: temp, env: { ...process.env, ...env }, windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'], timeout: 120000, encoding: 'utf8'
});
const sign = (args, env) => run(java('java'), ['-jar', path.join(tools, 'lib/apksigner.jar'), ...args], env);

try {
  const hosts = path.join(root, 'src/shield-hosts.txt');
  fs.mkdirSync(path.join(temp, 'assets'));
  fs.copyFileSync(hosts, path.join(temp, 'assets/shield-hosts.txt'));
  const address = path.join(android, 'src/Address.java');
  run(java('javac'), ['--release', '11', '-d', 'unit', address, path.join(root, 'tests/AddressTest.java'),
    path.join(android, 'src/Shield.java'), path.join(root, 'tests/ShieldTest.java')]);
  run(java('java'), ['-ea', '-cp', 'unit', 'app.omnid.browser.preview.AddressTest']);
  run(java('java'), ['-ea', '-cp', 'unit', 'app.omnid.browser.preview.ShieldTest', hosts]);
  console.log('Passed address, scheme and Shield checks.');
  fs.cpSync(path.join(android, 'res'), path.join(temp, 'res'), { recursive: true });
  fs.mkdirSync(path.join(temp, 'res/drawable-nodpi'));
  run(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Drawing
    $image=[Drawing.Image]::FromFile($env:OMNID_MARK)
    $icon=[Drawing.Bitmap]::new($image,192,192)
    $icon.Save((Join-Path $PWD 'res/drawable-nodpi/mark.png'),[Drawing.Imaging.ImageFormat]::Png)
    $icon.Dispose()
    $image.Dispose()
  `], { OMNID_MARK: path.join(root, 'src/brand/omnid-mark.png') });
  const code = version.split('.').reduce((value, part) => value * 1000 + Number(part), 0);
  run(tool('aapt2'), ['compile', '--dir', 'res', '-o', 'resources.zip']);
  run(tool('aapt2'), ['link', '-A', 'assets', '-I', platform, '--manifest', path.join(android, 'AndroidManifest.xml'),
    '--version-code', String(code), '--version-name', version + '-preview', '--java', 'generated',
    '-o', 'preview.apk', 'resources.zip']);
  const source = ['Address', 'Shield', 'BrowserApp', 'Browser', 'Work'].map(file => path.join(android, 'src', file + '.java'));
  run(java('javac'), ['-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath',
    [platform, path.join(tools, 'core-lambda-stubs.jar')].join(path.delimiter),
    '-d', 'classes', 'generated/app/omnid/browser/preview/R.java', ...source]);
  run(java('jar'), ['--create', '--file', 'code.jar', '-C', 'classes', '.']);
  fs.mkdirSync(path.join(temp, 'dex'));
  run(java('java'), ['-cp', path.join(tools, 'lib/d8.jar'), 'com.android.tools.r8.D8',
    '--release', '--min-api', '28', '--lib', platform, '--output', 'dex', 'code.jar']);
  run(java('jar'), ['--update', '--file', 'preview.apk', '-C', 'dex', 'classes.dex']);
  run(tool('zipalign'), ['-p', '4', 'preview.apk', 'aligned.apk']);
  // A one-build key cannot sign upgrades. Keep it outside the repository and discard after verification.
  const keyEnv = { OMNID_PREVIEW_PASS: randomBytes(32).toString('hex') };
  run(java('keytool'), ['-genkeypair', '-noprompt', '-alias', 'preview', '-storetype', 'PKCS12',
    '-keystore', 'preview.p12', '-storepass:env', 'OMNID_PREVIEW_PASS', '-keyalg', 'RSA',
    '-keysize', '3072', '-validity', '365', '-dname', 'CN=OMNID Local Preview'], keyEnv);
  sign(['sign', '--ks', 'preview.p12', '--ks-pass', 'env:OMNID_PREVIEW_PASS',
    '--v4-signing-enabled', 'false', '--out', 'signed.apk', 'aligned.apk'], keyEnv);
  const result = sign(['verify', '--verbose', 'signed.apk']);
  assert.match(result, /Verified using v3 scheme.*true/);
  run(tool('zipalign'), ['-c', '-p', '4', 'signed.apk']);
  const info = run(tool('aapt'), ['dump', 'badging', 'signed.apk']);
  assert.ok(info.includes("package: name='app.omnid.browser.preview'"));
  assert.ok(info.includes("launchable-activity: name='app.omnid.browser.preview.Browser'"));
  assert.ok(info.includes("sdkVersion:'28'") && info.includes("targetSdkVersion:'36'"));
  assert.deepEqual([...info.matchAll(/uses-permission: name='([^']+)'/g)].map(m => m[1]), ['android.permission.INTERNET']);
  assert.match(run(tool('aapt'), ['list', 'signed.apk']), /^classes\.dex\r?$/m);
  const output = path.join(root, 'dist', 'OMNID-' + version + '-android-preview.apk');
  publish(path.join(temp, 'signed.apk'), output, false);
  console.log('Verified APK signature, alignment, manifest, permission list and DEX:', output);
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
