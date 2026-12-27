const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const manifest = require('../../package.json');
const { environment, powershell, thumbprint, trust, upgradeCode, versionNumber } = require('../../src/windows-update.cjs');

const root = path.resolve(__dirname, '../..');
const runtime = path.join(root, 'node_modules/electron/dist');
const sources = [
  'editing.cjs',
  'personalization.cjs', 'personalize.js', 'wallpaper.js', 'personalize.css', 'arrow.svg',
  'privacy.cjs', 'shield.cjs', 'shield-hosts.txt', 'panic.cjs', 'paused.html', 'paused.css',
  'private.cjs', 'private-preload.cjs', 'private.html', 'private.css', 'private.js',
  'favicon.cjs', 'icon-cache.cjs', 'organization.cjs', 'organizer.css', 'organizer.js', 'appearance.cjs', 'brand/omnid-mark.png', 'brand/omnid-primary.png', 'core.cjs', 'index.html',
  'landscape.js', 'library-store.cjs', 'library.css', 'library.js', 'main.cjs', 'manager.css',
  'manager.js', 'preload.cjs', 'resources.cjs', 'resources.css', 'resources.js', 'services.cjs',
  'settings.css', 'settings.js', 'storage.cjs', 'style.css', 'browser-chrome.js', 'ui.js', 'windows-update.cjs',
];
const binaries = [
  'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll',
  'electron.exe', 'electron_wer.dll', 'ffmpeg.dll', 'icudtl.dat', 'LICENSE',
  'LICENSES.chromium.html', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
  'version', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll',
];

function configuration(mode, env = process.env) {
  if (mode === '--unsigned') return {};
  if (mode !== '--release') throw Error('Choose --unsigned or --release explicitly.');
  const publisher = env.OMNID_SIGNER;
  if (!thumbprint.test(publisher)) throw Error('Release requires OMNID_SIGNER (approved uppercase certificate thumbprint).');
  const url = new URL(env.OMNID_TIMESTAMP);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw Error('OMNID_TIMESTAMP must be an approved timestamp server URL without credentials.');
  }
  return { publisher, timestamp: url.href };
}

function inventory() {
  const locales = fs.readdirSync(path.join(runtime, 'locales')).filter(x => /^[a-z]{2,3}(-[A-Z]{2})?\.pak$/.test(x));
  if (!locales.includes('en-US.pak')) throw Error('Missing en-US locale.');
  const files = new Map();
  for (const file of [...binaries, ...locales.map(x => 'locales/' + x)]) {
    files.set(file === 'electron.exe' ? 'OMNID.exe' : file, path.join(runtime, file));
  }
  for (const file of sources) files.set('resources/app/src/' + file, path.join(root, 'src', file));
  return files;
}

function run(exe, args, options = {}) {
  execFileSync(exe, args, { windowsHide: true, stdio: 'inherit', ...options });
}

function sign(file, signing) {
  if (!signing.publisher) return;
  run(powershell, ['-NoProfile', '-NonInteractive', '-Command', trust + String.raw`
    $cert = Get-Item -LiteralPath ('Cert:\CurrentUser\My\' + $env:OMNID_SIGNER)
    if (!$cert.HasPrivateKey) { throw 'No signing key available' }
    $null = Set-AuthenticodeSignature -LiteralPath $env:OMNID_FILE -Certificate $cert -HashAlgorithm SHA256 -TimestampServer $env:OMNID_TIMESTAMP
    $null = Assert-Publisher $env:OMNID_FILE
  `], { env: environment({ OMNID_FILE: file, OMNID_SIGNER: signing.publisher, OMNID_TIMESTAMP: signing.timestamp }) });
}

function stage(payload, signing) {
  if (manifest.name !== 'identity-browser' || manifest.main !== 'src/main.cjs' || versionNumber(manifest.version) === null) {
    throw Error('Unexpected profile identity, entry point or MSI version.');
  }
  const version = manifest.devDependencies.electron;
  if (require('../../node_modules/electron/package.json').version !== version ||
      fs.readFileSync(path.join(runtime, 'version'), 'utf8').trim() !== version) throw Error('Electron version mismatch.');
  for (const [relative, source] of inventory()) {
    if (!fs.lstatSync(source).isFile() || fs.realpathSync(source) !== source) throw Error('Unexpected source for ' + relative);
    const target = path.join(payload, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
  const { name, main, version: appVersion } = manifest;
  fs.writeFileSync(path.join(payload, 'resources/app/package.json'),
    JSON.stringify({ name, main, version: appVersion, updatePublisher: signing.publisher }) + '\n', { flag: 'wx' });
  const exe = path.join(payload, 'OMNID.exe');
  run(powershell, ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $ErrorActionPreference = 'Stop'
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead((Join-Path $PWD 'OMNID.exe')))
    $reader.BaseStream.Position = 60
    $reader.BaseStream.Position = $reader.ReadUInt32()
    if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw 'Expected an x64 Windows binary' }
    $reader.Dispose()
    if ((Get-Item -LiteralPath '.\OMNID.exe').VersionInfo.ProductVersion -ne $env:OMNID_ENGINE) { throw 'Unexpected Electron executable' }
    Add-Type -AssemblyName System.Drawing
    $logo = [Drawing.Image]::FromFile((Resolve-Path '.\resources\app\src\brand\omnid-mark.png').Path)
    $output = [IO.BinaryWriter]::new([IO.File]::Create((Join-Path $PWD 'OMNID.ico')))
    $sizes = 256,64,48,32,16
    $output.Write([uint16]0)
    $output.Write([uint16]1)
    $output.Write([uint16]$sizes.Count)
    $offset = 6 + 16*$sizes.Count
    $images = foreach ($size in $sizes) {
      $bitmap = [Drawing.Bitmap]::new($logo, $size, $size)
      $png = [IO.MemoryStream]::new()
      $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
      $output.Write([uint32](($size % 256)*257))
      $output.Write([uint16]1)
      $output.Write([uint16]32)
      $output.Write([uint32]$png.Length)
      $output.Write([uint32]$offset)
      $offset += $png.Length
      ,$png.ToArray()
      $bitmap.Dispose()
      $png.Dispose()
    }
    foreach ($bytes in $images) { $output.Write([byte[]]$bytes) }
    $output.Dispose()
    $logo.Dispose()
  `], { cwd: payload, env: environment({ OMNID_ENGINE: version }) });
  sign(exe, signing);
}

function publish(installer, output, signed) {
  const digest = createHash('sha256').update(fs.readFileSync(installer)).digest('hex');
  const directory = path.dirname(output);
  const name = path.basename(output);
  const checksum = output + '.sha256';
  const checksumContents = digest + '  ' + name + '\n';
  fs.mkdirSync(directory, { recursive: true });
  if (!fs.lstatSync(directory).isDirectory()) throw Error('Unexpected dist link');
  // Never overwrite a signed deliverable or follow an existing output link.
  for (const file of [output, checksum]) {
    const old = fs.lstatSync(file, { throwIfNoEntry: false });
    if (old && (!old.isFile() || old.nlink !== 1 || signed)) throw Error('Refusing existing release or unsafe output.');
  }
  if (!signed) {
    fs.copyFileSync(installer, output);
    fs.writeFileSync(checksum, checksumContents);
    return digest;
  }

  const staging = fs.mkdtempSync(path.join(directory, '.omnid-release-'));
  try {
    const stagedInstaller = path.join(staging, name);
    const stagedChecksum = stagedInstaller + '.sha256';
    fs.copyFileSync(installer, stagedInstaller);
    fs.writeFileSync(stagedChecksum, checksumContents, { flag: 'wx' });

    // Hard links publish complete files without replacing a competing output.
    fs.linkSync(stagedChecksum, checksum);
    try {
      fs.linkSync(stagedInstaller, output);
    } catch (error) {
      fs.unlinkSync(checksum);
      throw error;
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
  return digest;
}

function build(mode) {
  const signing = configuration(mode);
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use Windows x64.');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnid-build-'));
  try {
    const msiTool = path.join(temp, 'Msi.exe');
    const payload = path.join(temp, 'payload');
    const installer = path.join(temp, 'setup.msi');
    const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    run(compiler, ['/nologo', '/out:' + msiTool, path.join(__dirname, 'Msi.cs')]);
    stage(payload, signing);
    run(msiTool, [payload, installer, manifest.version, upgradeCode], { cwd: temp });
    sign(installer, signing);
    const name = 'OMNID-' + manifest.version + '-x64' + (signing.publisher ? '' : '-unsigned') + '.msi';
    const output = path.join(root, 'dist', name);
    const digest = publish(installer, output, Boolean(signing.publisher));
    console.log(signing.publisher ? 'Signed and timestamped' : 'UNSIGNED TEST BUILD', output, digest);
    return output;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (require.main === module) {
  try { build(process.argv.length === 3 && process.argv[2]); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { build, configuration, inventory, publish, stage };
