# Phase 09 · Windows packaging and local updates

**Unsigned test build only.** The x64 MSI was built and extracted on Windows build 26300 with Node 24.21.0 and Electron 45.8.2. No installer was registered. Production signing and installed upgrade testing are still pending.

## Build and verify

Run these commands in the repository root on Windows x64 with the locked Electron runtime already present. The tools use Windows PowerShell, the .NET Framework compiler, Windows Installer database APIs, MakeCab and Expand. No additional npm packages are required.

| Command | Result |
| --- | --- |
| `npm.cmd run test:installer` | Tests synthetic MSI files, version ordering, update consent and release output recovery. |
| `npm.cmd run build:windows` | Writes `dist/OMNID-<version>-x64-unsigned.msi` and its `.sha256` file for the current package version. |
| `npm.cmd run test:package` | Checks the digest, reads the MSI database, extracts the embedded cabinet and compares the files to the checkout. It starts the extracted browser four times with a disposable profile and a loopback page. |
| `npm.cmd run test:regression` | Runs the Node suite, four renderer configurations and nine Electron suites. Run the full package check separately after building. |

The test package contains 96 files including both Electron license notices, the two supplied logos and the browser sources. The [Electron application directory](https://www.electronjs.org/docs/latest/tutorial/application-distribution) contains a minimal package manifest. Its name stays `identity-browser` so the default Electron profile identity stays consistent. SQLite data, cookies and session partitions are outside the installer file list. The package test checked workspace and tab IDs, clean shutdown, and distinct persistent cookies for two workspaces at the same origin.

## Windows installation contract

The MSI targets `%LOCALAPPDATA%\Programs\OMNID` for the current user and defines a Start menu shortcut and uninstall entry. Keep the UpgradeCode in `src/windows-update.cjs` stable across releases. The three-part version controls the ProductCode. Each build gets a new PackageCode. Increment the version before distributing changed files. The [Upgrade table](https://learn.microsoft.com/en-us/windows/win32/msi/upgrade-table) identifies older products and blocks downgrades. Removal runs after InstallInitialize inside the [major upgrade](https://learn.microsoft.com/en-us/windows/win32/msi/major-upgrades) transaction. Installer rollback cannot undo a later browser profile migration.

## Release signing

Only an authorized release operator should use `npm.cmd run build:release`. Set `OMNID_SIGNER` to the approved uppercase certificate thumbprint in the current user's Personal store and `OMNID_TIMESTAMP` to the approved timestamp service URL. Keep private keys out of the repository. The build uses [Set-AuthenticodeSignature](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/set-authenticodesignature?view=powershell-5.1) with SHA-256 on the staged executable before compression and on the finished MSI. Each signature must validate with the configured certificate and a timestamp. The checksum helps detect changed bytes. It does not establish publisher identity.

Signed output requires a filesystem with hard links. The build stages both files before publishing the checksum and then the MSI. A caught write failure allows a retry. If the process is killed between the two links, inspect any orphaned checksum before retrying. Existing signed output is never overwritten.

## Apply a local update

Open **Settings → About** to see the OMNID and Chromium versions. Development and unsigned builds disable **Choose update**. In a signed build, choose a newer signed OMNID MSI from a fixed local drive. The main process opens the native picker and checks both the browser and installer signatures. It also checks the MSI family, manufacturer, product name, x64 architecture and numeric version. Cancel is the default.

Choose **Update on exit**, save work, finish downloads and close all OMNID windows. After a clean shutdown the helper waits for the browser process to exit, rechecks the file digest and signer, and starts Windows Installer. A failed session save postpones the update. Select the installer again after recovery. There is no automatic update feed. Certificate rotation requires a separately reviewed transition because the current build pins one signer.

## Before distribution

- Approve the product identity, license, publisher and timestamp service. Verify signatures with a real release certificate. Valid-signer scenarios currently use test data. Windows rejected the actual unsigned package in the update check.
- On an approved disposable Windows account, verify fresh installation, shortcuts, running-app deferral, signed upgrade, downgrade refusal, rollback after a failed replacement, uninstall and reinstall. Check the same profile and two workspace sessions throughout. Only table inspection and extracted application launches have run here.
- Complete the outstanding [Phase 08 review](phase-08.md) and repeat the release checklist in the [master plan](master-plan.md). No production release or update was published.
