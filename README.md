# OMNID Web Browser

[Windows EXE and Android APK previews](docs/deployment.md) are available through `npm.cmd run build:exe` and `npm.cmd run build:apk`. These build commands do not install anything. Android has a separate native WebView interface and a smaller feature set.

[Phase 12](docs/phase-12.md) adds workspace Speed Dial, live wallpaper and an optional game hub under **Settings → New tab**. Under **Appearance**, choose interface sounds, local music, cursor style, page filters and built-in theme packs.

**Settings** (Ctrl+,) brings Appearance, New tab, Workspaces, Library, Privacy, Resources and About into one searchable panel. Type **downloads** or **permissions** and press Enter to jump to that section. Search engine changes apply immediately. Save or cancel appearance previews before opening a tool.

**Links on Windows** that request a separate page open in a new tab in the same workspace or private window. Drag a web link onto the tab strip or **+** to open it in a new tab and keep the original page open. Normal clicks still open in place. Sites can still request dedicated popups for dialogs such as sign-in.

**Private windows** (Ctrl+Shift+N) use the regular tab strip, address bar, theme and new-tab page. The Private badge stays visible while you browse. Tabs and popups share one temporary session per private window. Closing the last tab ends that session. Files you save remain on disk.

[Phase 11](docs/phase-11.md) adds workspace ad and tracker blocking, a data cleaner and local browser profiles in **Settings → Privacy**. Press **Ctrl+Shift+N** for a private window or **F12** to hide and mute OMNID. Press F12 again to return. Recording can continue while hidden.

**OMNID Shield** is on by default on Windows and Android. Select the shield near the address bar on Windows or in the bottom toolbar on Android. Choose Standard, Strict or Off, see blocked requests, or allow a site that needs an exception. Reload the page after changing protection. [Coverage and optional updates](docs/phase-11.md#omnid-shield)

[Phase 10](docs/phase-10.md) adds **Ctrl+Shift+A** to find and organize tabs in your workspace. Group tabs, add emoji, switch to a vertical strip or compare two pages side by side. Press **F6** to switch panes. Regular and pinned tabs show the site's favicon when available.

**Custom live wallpaper** — In **Settings → New tab**, click **Choose video or GIF** and select a local MP4, WebM or GIF up to 25 MB. Click **Save changes**. OMNID keeps a copy in the current workspace. The regular wallpaper appears on battery power or with reduced motion enabled.

**Profile upgrade** — OMNID 0.1.6 upgrades saved profiles to SQLite schema v6. Older builds cannot read that schema. Keep a closed-profile backup if you plan to downgrade.

[Phase 09](docs/phase-09.md) adds a per-user Windows x64 MSI and local update checks in **Settings → About**. The current build is unsigned and for testing only. Use `npm.cmd run build:windows` followed by `npm.cmd run test:package` to build and test without installing.

Run `npm.cmd start` from the project directory to open OMNID on Windows. A fresh profile starts with **Personal** and **Work**. Each workspace has its own tabs, cookies and site storage.

[Phase 08](docs/phase-08.md) restricts the local browser interface’s permissions, checks which frame sends and receives browser commands, and adds a regression test for untrusted HTTPS certificates.

[Phase 07](docs/phase-07.md) adds a **Resource monitor**. Press **Shift+Esc** or choose the pulse icon in the sidebar. See CPU and memory use, then choose **Suspend** on an eligible background tab to release its page. Save edits first. Selecting the tab again reloads the site in the same workspace.

[Phase 06](docs/phase-06.md) adds **Settings**. Press **Ctrl+,** or choose the gear in the sidebar to preview themes, accents and tab spacing. On a new tab, choose **Customize** to change the wallpaper, clock and quick links. Save changes to apply them across workspaces in this profile. **Esc** discards the preview.

[Phase 05](docs/phase-05.md) adds a separate library for each workspace. Choose the books icon near the bottom of the sidebar, or use **Ctrl+H** for history, **Ctrl+Shift+O** for bookmarks and **Ctrl+J** for downloads. Press **Ctrl+D** to save the current page. Choose the site icon in the address bar to manage permissions.

[Phase 04](docs/phase-04.md) adds SQLite storage and crash recovery. [Phase 03](docs/phase-03.md) covers account setup and identifies the workspace and site in popup titles. [Phase 02](docs/phase-02.md) covers workspace management and isolation. [Phase 01](docs/phase-01.md) covers navigation and tabs. [Phase 00](docs/phase-00.md) records the initial two-account Google and ChatGPT checks.

![Account setup in the Personal workspace](docs/phase-03.png)

## Set up an account

1. Select a workspace. Choose **Account setup** on a new tab or the person icon beside the address bar.
2. Choose **Google**. Complete sign-in and verification on Google's page.
3. Use the person icon to return. Optionally enter a nickname and select **Save label**. Labels are local, unverified reminders stored in plain text. Keep them free of sensitive information.
4. Choose **ChatGPT**, then **Continue with Google** on ChatGPT. Check which account appears. Stop if a provider refuses sign-in.

Each button opens a fresh tab in the current workspace. To add another account, switch workspaces and repeat. Sign out directly on each site. Clearing a label leaves site sessions unchanged.

[How popup titles work and how to test account setup](docs/phase-03.md)

## Manage workspaces

Select the workspace name beside the address bar or the four-square button at the bottom of the sidebar. Choose a workspace, edit its name, color or optional account label, then select **Save changes**.

- **Archive** closes the workspace's pages and popups and keeps its saved tabs and site data. Choose **Restore** under **Archived** to bring it back.
- **Delete…** asks for confirmation before clearing that workspace's tabs, library, permissions and site data. Downloaded files stay on disk. Finish or cancel active transfers before archiving or deleting a workspace. The last active workspace stays available.
- Right-click a tab and select **Move to workspace** to reopen it using the destination's sign-in session. Save any work first. The new tab starts with fresh history and omits query strings, fragments and recognized sensitive paths.

[View the workspace manager and verification results](docs/phase-02.md)

## Browse

- Switch workspaces with the left sidebar. Its **+** creates a workspace. Enter a name and choose **Create**, or press **Escape** to cancel. Confirm account identity on the website itself.
- Press **Ctrl+L** to type an HTTP or HTTPS address, hostname or search. Bare hostnames use HTTPS and loopback addresses such as `localhost:3000` use HTTP.
- On Windows, press **Space** after a common English typo such as `teh` to correct it locally. Use **Ctrl+Z** to undo. Right-click a website text field to toggle **Autocorrect English in this tab** or choose a spelling suggestion when available. The toggle lasts for the current page view and its navigations. Automatic fixes use a short built-in list and skip the address bar, password fields and fields with spelling disabled.
- In Windows, use **Ctrl+C**, **Ctrl+X**, **Ctrl+V** or **Ctrl+Shift+V** for copy, cut, paste or plain-text paste. Right-click a selection or text field for the editing menu. A focused site's Copy button can write to the clipboard after a user action. For a site that requests automatic clipboard access, paste directly into its text field instead.
- Choose Google, DuckDuckGo or Bing beside the new-tab search field. This choice applies to both search fields across all workspaces. The default is Google. The new-tab page loads locally and opens a shortcut site only when you select it.
- Use **Ctrl+T** to open a tab and **Ctrl+W** to close it. Closing the last tab leaves a new blank tab. Right-click a tab or choose **…** for pinning, duplication, moving and closing. Duplicates open with fresh navigation history in the same workspace.
- Drag tabs or use **Ctrl+Shift+Page Up/Down** to reorder them. Pinned tabs stay together on the left. Use the mouse wheel over a crowded strip to scroll.
- Press **Ctrl+Tab** or **Ctrl+Shift+Tab** to switch tabs. Use **Alt+Left/Right** for history, **Ctrl+R** to reload and **Escape** to stop a load. The keyboard button on a new tab lists more shortcuts.

## Run the offline checks

Use Node.js 24 from the project directory. For a fresh checkout, run `npm.cmd ci` to install the locked dependencies, including Electron 45.8.2. The Electron npm package may fetch the Windows binary on first use.

| PowerShell command | What it checks |
| --- | --- |
| `npm.cmd run test:regression` | Node, renderer and Electron suites, excluding the full package check, benchmark and manual sign-in |
| `npm.cmd run test:installer` | Installer tables, signing configuration, release file recovery and update decisions |
| `npm.cmd run test:organization` | Site icons, live tab search, split focus, layout and group restoration |
| `npm.cmd run test:package` | Extract the unsigned MSI, compare its files and test two isolated workspaces across restarts |
| `npm.cmd test` | SQLite migration and rollback, privacy, restoration, tab and workspace commands, and manual launchers |
| `npm.cmd run test:renderer` | Browser controls in installed Chrome or Edge at three window sizes using a simulated preload bridge. Set `CHROME_EXE` to select another installed Chromium executable. |
| `npm.cmd run test:electron` | Workspace and popup isolation, navigation, permissions, synthetic logout and restart |
| `npm.cmd run test:tabs` | Window resizing, keyboard shortcuts, navigation, stop and retry, duplication, ordering, pinning and restart |
| `npm.cmd run test:workspaces` | Tab transfer, archiving, restart, nested popup cleanup, deletion and isolation across three launches |
| `npm.cmd run test:onboarding` | Provider buttons redirected to local fixtures, popup titles, focus, labels, restart and isolated sign-out |
| `npm.cmd run test:recovery` | Legacy migration, forced exit during a transaction, window and tab recovery, renderer crashes and newer schema refusal |
| `npm.cmd run test:library` | Two workspaces, two loopback sites, permission grant and reset, bookmarks, history, downloads and restart |
| `npm.cmd run test:appearance` | Settings from a live tab, keyboard focus, cancel, locked saves and retry, restart, privacy links and reset |
| `npm.cmd run test:resources` | Resource monitor, consent, page veto, media and download protection, suspension, reload and restart |
| `npm.cmd run test:security` | Shell restrictions, website and popup isolation, command validation and certificate rejection. Requires OpenSSL from Git for Windows or on the system path. |
| `npm.cmd run benchmark` | [Local performance measurements](docs/phase-07.md#measurements) with up to 50 loopback tabs and a fresh profile |

Each Electron suite uses a loopback site and a disposable profile. The suites require the installed Electron module or an absolute path in `ELECTRON_EXE`. The tabs test deliberately interrupts a local response to exercise the error screen.

## Repeat the manual sign-in check

Run `npm.cmd run phase03:auth` for the [two-workspace setup check](docs/phase-03.md#manual-check). It uses a separate profile in `%LOCALAPPDATA%\OMNID Phase 03` and starts on a local new tab on first use. Close every test window and run the same command to check restart persistence. The earlier [Phase 00 launcher](docs/phase-00.md#manual-decision-procedure) uses its own profile.

## Storage and recovery

OMNID opens the active tab and loads the other tabs as you select them. After an unexpected exit, the current site waits for **Restore tab**. If one page crashes, use **Reload tab** or **Ctrl+R**. Forms and unsaved edits may be lost.

The main process saves workspace and tab metadata, search preference, window bounds, appearance and library records in `workspaces.sqlite` in the Electron profile. Phase 12 adds workspace personalization records. Chromium keeps cookies and site storage in a separate persistent partition for each workspace ID. Keep the profile private.

On first use, OMNID imports any valid `workspaces.json` once and leaves that file unchanged. The old file can still contain personal information. Keep `workspaces.sqlite.cutover` with the database. If startup reports a storage problem, close the app and follow the [recovery guidance](docs/phase-04.md#when-storage-is-unavailable). Removing individual files or opening the profile in an older version can make workspaces inaccessible or bring back stale data.

The shell uses plain JavaScript and CSS. SQLite comes with the installed runtime. See the [roadmap](docs/master-plan.md) for later phases.
