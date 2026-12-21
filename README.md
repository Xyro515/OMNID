# OMNID Web Browser

Run `npm.cmd start` from the project directory to open OMNID on Windows. A fresh profile starts with **Personal** and **Work**. Each workspace has its own tabs, cookies and site storage.

[Phase 02](docs/phase-02.md) adds workspace management and partition ownership. [Phase 01](docs/phase-01.md) covers the browser window, navigation and ordinary tabs. The [Phase 00 results](docs/phase-00.md) record the two-account Google and ChatGPT checks. See the [master plan](docs/master-plan.md) for later phases.

![OMNID sidebar and new-tab page](docs/phase-02.png)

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

Each Electron suite uses a loopback site and a disposable profile. The suites require the installed Electron module or an absolute path in `ELECTRON_EXE`. The tabs test deliberately interrupts a local response to exercise the error screen.

## Repeat the manual sign-in check

For the [manual two-account test](docs/phase-00.md#manual-decision-procedure), first run `npm.cmd run test:electron`. If it passes, run `npm.cmd run phase00:auth`. This opens a separate, persistent profile in `%LOCALAPPDATA%\Identity Browser Phase 00`. Each initial workspace has a Google tab and a ChatGPT tab. Use the same command after closing every test window to check restart persistence.

## Storage

Each workspace uses a persistent Chromium session keyed by its UUID. The main process saves tab order, pins, search preference, workspace names, colors, optional account labels, archive status, active selections, and restore addresses to `workspaces.json` in the Electron user data directory. Treat that directory as private. Site storage lives in Chromium partitions.

The file keeps origins in plaintext. It omits queries, fragments, and page titles. On Windows the app uses Electron safe storage for ordinary paths when available. Legacy URLs, recognized sensitive routes such as invitations and sign-in callbacks, and unreadable encrypted paths reopen at the site's root. A site may use private URLs that the route filter does not recognize.

If the app reports invalid metadata, keep the original private. Close the app and repair the file, or move it to a private backup location before restarting. Starting without it creates new workspace IDs. The new workspaces cannot see the old partitions.

The shell uses plain JavaScript and CSS. Packaging, SQLite, account onboarding, and the rest of the [roadmap](docs/master-plan.md) remain deferred.
