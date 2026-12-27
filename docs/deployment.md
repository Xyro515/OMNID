# OMNID 0.1.7 preview packages

These are local evaluation builds. No production signing, installation, uploads or store submission took place.

Version 0.1.7 fixes Windows clipboard shortcuts, adds an editing menu and supports gesture-initiated website Copy buttons. Android features are unchanged. Existing 0.1.6 Android testers can keep their current installation.

## Windows x64

Run `npm.cmd run build:exe` on Windows with the existing Electron dependency and Phase 09 build prerequisites. The command rebuilds the unsigned MSI, embeds it in the setup program and checks that extraction returns the same bytes. Run `npm.cmd run test:package` for the MSI inventory and four launches under temporary profiles.

- `dist/OMNID-0.1.7-x64-setup-unsigned.exe` is the single-file installer. Normal launch asks for confirmation before Windows Installer starts. To extract only, use `--extract` followed by a new local .msi filename.
- `dist/OMNID-0.1.7-x64-portable/OMNID.exe` runs from the unpacked folder. Keep the entire folder together. Browser data still uses the normal Windows user profile. Back up a closed profile before upgrading to SQLite v6.
- The setup executable and MSI are unsigned. Keep this build internal. Production requires an approved publisher, a signed and timestamped release payload and installer, and separate installed upgrade, rollback and uninstall testing. See [Phase 09](phase-09.md).

## Android 9 and later

Run `npm.cmd run build:apk` on Windows with a JDK on PATH or JAVA_HOME, SDK platform 36 and Android Build Tools 36.0.0. The script uses ANDROID_HOME, ANDROID_SDK_ROOT or the default local Android SDK folder. It runs address tests and verifies APK signing, alignment, package, launcher, SDK versions, Internet permission and DEX presence.

`dist/OMNID-0.1.7-android-preview.apk` is a native Android WebView preview. It uses package `app.omnid.browser.preview` with a temporary signing key discarded after the build. Each rebuild has a new key. Upgrading in place is unavailable. Uninstalling a prior preview deletes its local data.

The workspace button switches between Personal and Work. Each uses a separate process and WebView data directory. The address bar accepts HTTPS addresses and sends search words to Google. Use + to open a tab and the tab count to switch or close tabs. Each workspace supports up to 12 in-memory tabs. The mobile preview does not include desktop profile import, tab restoration, custom wallpapers, library, private mode, download management or desktop settings. Embedded sign-in may be unavailable.

Before distribution, verify browsing, workspace cookie separation, navigation and lifecycle behavior on Android devices. Establish an approved application ID, long-lived signing credentials and an update process. No Android installation or runtime checks were performed.

## Integrity

Each packaged EXE, MSI and APK has a sibling `.sha256` file. Compare the hex digest with `Get-FileHash -Algorithm SHA256` on the corresponding file. A checksum alone does not establish publisher identity.
