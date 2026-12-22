# OMNID Web Browser

Run `npm.cmd start` from the project directory to open OMNID on Windows. A fresh profile starts with **Personal** and **Work**. Each workspace has its own tabs, cookies and site storage.

[Phase 03](docs/phase-03.md) adds account setup and identifies the workspace and site in popup titles. [Phase 02](docs/phase-02.md) covers workspace management and isolation. [Phase 01](docs/phase-01.md) covers navigation and tabs. [Phase 00](docs/phase-00.md) records the initial two-account Google and ChatGPT checks.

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
- **Delete…** asks for confirmation before clearing that workspace's tabs and site data. The last active workspace stays available.
- Right-click a tab and select **Move to workspace** to reopen it using the destination's sign-in session. Save any work first. The new tab starts with fresh history and omits query strings, fragments and recognized sensitive paths.

[View the workspace manager and verification results](docs/phase-02.md)

## Browse

- Switch workspaces with the left sidebar. Its **+** creates a workspace. Enter a name and choose **Create**, or press **Escape** to cancel. Confirm account identity on the website itself.
- Press **Ctrl+L** to type an HTTP or HTTPS address, hostname or search. Bare hostnames use HTTPS and loopback addresses such as `localhost:3000` use HTTP.
- Choose Google, DuckDuckGo or Bing beside the new-tab search field. This choice applies to both search fields across all workspaces. The default is Google. The new-tab page loads locally and opens a shortcut site only when you select it.
- Use **Ctrl+T** to open a tab and **Ctrl+W** to close it. Closing the last tab leaves a new blank tab. Right-click a tab or choose **…** for pinning, duplication, moving and closing. Duplicates open with fresh navigation history in the same workspace.
- Drag tabs or use **Ctrl+Shift+Page Up/Down** to reorder them. Pinned tabs stay together on the left. Use the mouse wheel over a crowded strip to scroll.
- Press **Ctrl+Tab** or **Ctrl+Shift+Tab** to switch tabs. Use **Alt+Left/Right** for history, **Ctrl+R** to reload and **Escape** to stop a load. The keyboard button on a new tab lists more shortcuts.

## Run the offline checks

Use Node.js 24 from the project directory. For a fresh checkout, run `npm.cmd ci` to install the locked dependencies, including Electron 45.8.2. The Electron npm package may fetch the Windows binary on first use.

| PowerShell command | What it checks |
| --- | --- |
| `npm.cmd test` | Address handling, tab and workspace commands, restore validation, metadata privacy and the manual test launcher |
| `npm.cmd run test:renderer` | Browser controls in installed Chrome or Edge at two widths using a simulated preload bridge. Set `CHROME_EXE` to select another installed Chromium executable. |
| `npm.cmd run test:electron` | Workspace and popup isolation, navigation, permissions, synthetic logout and restart |
| `npm.cmd run test:tabs` | Window resizing, keyboard shortcuts, navigation, stop and retry, duplication, ordering, pinning and restart |
| `npm.cmd run test:workspaces` | Tab transfer, archiving, restart, nested popup cleanup, deletion and isolation across three launches |
| `npm.cmd run test:onboarding` | Provider buttons redirected to local fixtures, popup titles, focus, labels, restart and isolated sign-out |

Each Electron suite uses a loopback site and a disposable profile. The suites require the installed Electron module or an absolute path in `ELECTRON_EXE`. The tabs test deliberately interrupts a local response to exercise the error screen.

## Repeat the manual sign-in check

Run `npm.cmd run phase03:auth` for the [two-workspace setup check](docs/phase-03.md#manual-check). It uses a separate profile in `%LOCALAPPDATA%\OMNID Phase 03` and starts on a local new tab on first use. Close every test window and run the same command to check restart persistence. The earlier [Phase 00 launcher](docs/phase-00.md#manual-decision-procedure) uses its own profile.

## Storage

Each workspace uses a persistent Chromium session keyed by its UUID. The main process saves tab order, pins, search preference, workspace names, colors, optional account labels, archive status, active selections, and restore addresses to `workspaces.json` in the Electron user data directory. Treat that directory as private. Site storage lives in Chromium partitions.

The file keeps origins in plaintext. It omits queries, fragments, and page titles. On Windows the app uses Electron safe storage for ordinary paths when available. Legacy URLs, recognized sensitive routes such as invitations and sign-in callbacks, and unreadable encrypted paths reopen at the site's root. A site may use private URLs that the route filter does not recognize.

If the app reports invalid metadata, keep the original private. Close the app and repair the file, or move it to a private backup location before restarting. Starting without it creates new workspace IDs. The new workspaces cannot see the old partitions.

The shell uses plain JavaScript and CSS. Packaging, SQLite and later features remain on the [roadmap](docs/master-plan.md).
