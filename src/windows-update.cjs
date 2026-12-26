const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

// One Windows product family across major upgrades. The profile name is independent.
const upgradeCode = '{3A03D286-0686-4DB7-AEBD-3FF808A0FB72}';
const thumbprint = /^[A-F0-9]{40}$/;
const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const args = ['-NoProfile', '-NonInteractive', '-Command'];

function versionNumber(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,4})$/.test(value)) return null;
  const [major, minor, build] = value.split('.').map(Number);
  if (major > 255 || minor > 255 || build > 65535) return null;
  return (major * 256 + minor) * 65536 + build;
}

function eligible(candidate, config) {
  const next = versionNumber(candidate.version);
  const current = versionNumber(config.version);
  return current !== null && next !== null && next > current &&
    candidate.name === 'OMNID' && candidate.manufacturer === 'OMNID' &&
    candidate.family === upgradeCode && candidate.platform === 'x64' &&
    thumbprint.test(config.publisher) && candidate.publisher === config.publisher &&
    candidate.valid === true && candidate.timestamped === true && /^[A-F0-9]{64}$/.test(candidate.digest);
}

// Pass data separately from fixed commands. Don't search the download directory for tools.
function environment(values) {
  return { ...process.env, ...values, PATH: system, PSModulePath: path.join(path.dirname(powershell), 'Modules') };
}

const trust = String.raw`
$ErrorActionPreference = 'Stop'
function Open-Package($file) {
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($file))
  if ($drive.DriveType -ne 'Fixed' -or ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Select a local installer.'
  }
  [IO.File]::Open($file, 'Open', 'Read', 'Read')
}
function Assert-Publisher($file) {
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or
      !$sig.TimeStamperCertificate -or $sig.SignerCertificate.Thumbprint -cne $env:OMNID_SIGNER) {
    throw 'This file does not have the required timestamped publisher signature.'
  }
  $sig
}
`;

const inspect = trust + String.raw`
$file = $env:OMNID_PACKAGE
$stream = Open-Package $file
$signature = Assert-Publisher $file
$null = Assert-Publisher $env:OMNID_BROWSER
$digest = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.GetType().InvokeMember('OpenDatabase','InvokeMethod',$null,$installer,@($file,0))
function Read-Property($name) {
  $sql = "SELECT Value FROM Property WHERE Property = '$name'"
  $view = $db.GetType().InvokeMember('OpenView','InvokeMethod',$null,$db,@($sql))
  $view.GetType().InvokeMember('Execute','InvokeMethod',$null,$view,$null) | Out-Null
  $row = $view.GetType().InvokeMember('Fetch','InvokeMethod',$null,$view,$null)
  $row.GetType().InvokeMember('StringData','GetProperty',$null,$row,@(1))
}
$summary = $db.GetType().InvokeMember('SummaryInformation','GetProperty',$null,$db,@(0))
$template = $summary.GetType().InvokeMember('Property','GetProperty',$null,$summary,@(7))
@{name=Read-Property 'ProductName';manufacturer=Read-Property 'Manufacturer'
  family=Read-Property 'UpgradeCode';version=Read-Property 'ProductVersion'
  platform=$template.Split(';')[0];publisher=$signature.SignerCertificate.Thumbprint
  valid=($signature.Status -eq 'Valid');timestamped=($null -ne $signature.TimeStamperCertificate)
  digest=$digest} | ConvertTo-Json -Compress
`;

async function readCandidate(file, publisher) {
  const { stdout } = await promisify(execFile)(powershell, [...args, inspect], {
    cwd: system, windowsHide: true, timeout: 60000,
    env: environment({ OMNID_PACKAGE: file, OMNID_BROWSER: process.execPath, OMNID_SIGNER: publisher }),
  });
  return JSON.parse(stdout.trim());
}

// Use a separate process so Windows Installer can replace the browser. Keep the
// verified local file open without write/delete sharing until msiexec exits.
const install = trust + String.raw`
try {
  $browser = Get-Process -Id ([int]$env:OMNID_PARENT) -ErrorAction SilentlyContinue
  if ($browser -and !$browser.WaitForExit(30000)) { throw 'Browser still running' }
  $file = $env:OMNID_PACKAGE
  $stream = Open-Package $file
  try {
    if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -cne $env:OMNID_DIGEST) { throw 'File changed' }
    $null = Assert-Publisher $file
    $arguments = '/i "' + $file + '" /passive /norestart MSIRESTARTMANAGERCONTROL=DisableShutdown'
    $process = [Diagnostics.Process]::Start("$env:SystemRoot\System32\msiexec.exe", $arguments)
    $process.WaitForExit()
    if ($process.ExitCode -notin 0,3010) { throw 'Installation failed' }
  } finally { $stream.Dispose() }
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  [Windows.Forms.MessageBox]::Show('Windows could not apply the OMNID update. Check the installer and try again.', 'OMNID update') | Out-Null
  exit 1
}
`;

function handoff({ file, digest, publisher }, failed) {
  const child = spawn(powershell, [...args, install], {
    cwd: system, detached: true, windowsHide: true, stdio: 'ignore',
    env: environment({ OMNID_PACKAGE: file, OMNID_DIGEST: digest, OMNID_SIGNER: publisher, OMNID_PARENT: String(process.pid) }),
  });
  child.once('error', failed);
  child.unref();
}

function createUpdater(config, dialog, verify = readCandidate, launch = handoff) {
  let busy = false;
  let pending;
  const enabled = config.packaged === true && thumbprint.test(config.publisher) && versionNumber(config.version) !== null;
  return {
    info: () => ({ version: config.version, updates: enabled, queued: !!pending }),
    async choose(win) {
      if (!enabled || busy || pending) return 'unavailable';
      busy = true;
      try {
        const result = await dialog.showOpenDialog(win, {
          title: 'Choose an OMNID update', properties: ['openFile'],
          filters: [{ name: 'Windows Installer', extensions: ['msi'] }],
        });
        if (result.canceled) return 'cancelled';
        const file = result.filePaths[0];
        if (!/^[a-z]:\\[^"<>|:*?\x00-\x1f]+\.msi$/i.test(file)) return 'rejected';
        const candidate = await verify(file, config.publisher);
        if (!eligible(candidate, config) || win.isDestroyed()) return 'rejected';
        const { response } = await dialog.showMessageBox(win, {
          type: 'question', title: 'OMNID update', buttons: ['Cancel', 'Update on exit'], cancelId: 0, defaultId: 0,
          message: 'Update OMNID from ' + config.version + ' to ' + candidate.version + '?',
          detail: 'Windows Installer will start after you close all OMNID windows. Save your work and finish downloads first.',
        });
        if (response !== 1 || win.isDestroyed()) return 'cancelled';
        pending = { file, digest: candidate.digest, publisher: config.publisher };
        return 'queued';
      } catch {
        return 'rejected';
      } finally {
        busy = false;
      }
    },
    onQuit(clean) {
      if (!pending) return;
      const approved = pending;
      pending = undefined;
      const failed = () => dialog.showErrorBox('OMNID update', 'Update postponed. Reopen OMNID and select the installer again.');
      if (!clean) return failed();
      try { launch(approved, failed); } catch { failed(); }
    },
  };
}

module.exports = { createUpdater, eligible, environment, powershell, readCandidate, thumbprint, trust, upgradeCode, versionNumber };
