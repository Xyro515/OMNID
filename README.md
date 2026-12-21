# Identity Browser v0.1

**[Phase 00 passed](docs/phase-00.md)** on Windows with Electron 45.8.2. Both workspaces restored their Google and ChatGPT sessions after restart. Signing out of both sites in Personal left Work signed in. The next step in the [master plan](docs/master-plan.md) is Phase 01, which covers the browser window, navigation, and ordinary tabs.

## Run the offline checks

Use Node.js 24 from the project directory. For a fresh checkout, run `npm.cmd ci` to install the locked dependencies, including Electron 45.8.2. The Electron npm package may fetch the Windows binary on first use.

| PowerShell command | What it checks |
| --- | --- |
| `npm.cmd test` | Navigation, workspace ownership, restore validation, and metadata privacy |
| `npm.cmd run test:renderer` | Local browser controls in installed Chrome or Edge using a simulated preload bridge. Set `CHROME_EXE` to select another installed Chromium executable. |
| `npm.cmd run test:electron` | Two launches of the real application with one disposable profile, a loopback website, and synthetic data. Requires an installed Electron module or an absolute path in `ELECTRON_EXE`. |

The Electron check fails if the runtime is absent. It checks navigation, same-workspace sharing, cross-workspace separation, popup ownership, denied notifications, remote bridge isolation, and restart behavior. The test removes its temporary profile on completion. See [Phase 00 results](docs/phase-00.md).

## Use the proof

Use `npm.cmd start` for ordinary browsing. For the [manual two-account test](docs/phase-00.md#manual-decision-procedure), first run `npm.cmd run test:electron`. If it passes, run `npm.cmd run phase00:auth`. This opens a separate, persistent profile in `%LOCALAPPDATA%\Identity Browser Phase 00`. Each initial workspace has a Google tab and a ChatGPT tab. Use the same command after closing every test window to check restart persistence.

- In the ordinary profile, **Personal** and **Work** each start with one blank tab. The sidebar **+** creates a workspace. Enter a name and choose **Create**, or press **Escape** to cancel.
- The top **+** opens a tab in the current workspace. Closing the last tab opens a blank replacement.
- Press **Ctrl+L** to focus the address bar. Type an HTTP or HTTPS address, a hostname, or a search. Search text goes to Google. A local address such as `localhost:3000` uses HTTP.
- The workspace name is a label. Confirm the signed-in account on the provider's site.

## Storage

Each workspace uses a persistent Chromium session keyed by its UUID. The main process saves tab order, workspace names, active selections, and restore addresses to `workspaces.json` in the Electron user data directory. Treat that directory as private. Site storage lives in Chromium partitions.

The file keeps origins in plaintext. It omits queries, fragments, and page titles. On Windows the app uses Electron safe storage for ordinary paths when available. Legacy URLs, recognized sensitive routes such as invitations and sign-in callbacks, and unreadable encrypted paths reopen at the site's root. A site may use private URLs that the route filter does not recognize.

If the app reports invalid metadata, keep the original private. Close the app and repair the file, or move it to a private backup location before restarting. Starting without it creates new workspace IDs. The new workspaces cannot see the old partitions.

The proof uses plain JavaScript and CSS. Packaging, SQLite, account onboarding, workspace deletion, and the rest of the [roadmap](docs/master-plan.md) remain deferred.
