# Identity Browser v0.1

This Windows proof of concept tests whether two workspaces can keep separate browser sessions. **Phase 00 is open.** The [master plan](docs/master-plan.md) requires real Electron and two-account sign-in checks before further work on the browser UI.

## Run the offline checks

Use Node.js 24 from the project directory. The first two commands work without a dependency install.

| PowerShell command | What it checks |
| --- | --- |
| `npm.cmd test` | Navigation, workspace ownership, restore validation, and metadata privacy |
| `npm.cmd run test:renderer` | Local browser controls in installed Chrome or Edge using a simulated preload bridge. Set `CHROME_EXE` to select another installed Chromium executable. |
| `npm.cmd run test:electron` | Two launches of the real application with one disposable profile, a loopback website, and synthetic data. Requires an installed Electron module or an absolute path in `ELECTRON_EXE`. |

The Electron check fails if the runtime is absent. It checks navigation, same-workspace sharing, cross-workspace separation, popup ownership, denied notifications, remote bridge isolation, and restart behavior. The test removes its temporary profile on completion. See [Phase 00 results](docs/phase-00.md).

## Use the proof

With a compatible installed Electron runtime, use `npm.cmd start` for the project module or `& $env:ELECTRON_EXE .` for an installed executable. The starter still declares Electron 39 and has no lockfile. **Do not use real accounts until a supported, patched runtime has been selected and the isolated smoke test passes.**

- **Personal** and **Work** each start with one blank tab. The sidebar **+** creates a workspace. Enter a name and choose **Create**, or press **Escape** to cancel.
- The top **+** opens a tab in the current workspace. Closing the last tab opens a blank replacement.
- Press **Ctrl+L** to focus the address bar. Type an HTTP or HTTPS address, a hostname, or a search. Search text goes to Google. A local address such as `localhost:3000` uses HTTP.
- The workspace name is a label. Confirm the signed-in account on the provider's site.

## Storage

Each workspace uses a persistent Chromium session keyed by its UUID. The main process saves tab order, workspace names, active selections, and restore addresses to `workspaces.json` in the Electron user data directory. Treat that directory as private. Site storage lives in Chromium partitions.

The file keeps origins in plaintext. It omits queries, fragments, and page titles. On Windows the app uses Electron safe storage for ordinary paths when available. Legacy URLs, recognized sensitive routes such as invitations and sign-in callbacks, and unreadable encrypted paths reopen at the site's root. A site may use private URLs that the route filter does not recognize.

If the app reports invalid metadata, keep the original private. Close the app and repair the file, or move it to a private backup location before restarting. Starting without it creates new workspace IDs. The new workspaces cannot see the old partitions.

The proof uses plain JavaScript and CSS. Packaging, SQLite, account onboarding, workspace deletion, and the rest of the [roadmap](docs/master-plan.md) remain deferred.
