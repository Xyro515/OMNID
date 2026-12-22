# Phase 04 storage and crash recovery

OMNID restores your workspaces, the selected tab in each one, tab order, pins, labels, colors, archive and deletion state, search engine and window placement. It opens only the selected page on startup. Background tabs load when selected.

![OMNID offering to restore the active tab after an unexpected exit](phase-04.png)

## After a crash

- **Unexpected exit.** The last selected web page stays paused. Choose **Restore tab**, press **Ctrl+R**, select a different tab or close the affected tab. The address bar works while a page is paused.
- **One tab crashes.** Choose **Reload tab**. The replacement page uses the same workspace partition. OMNID uses a filtered address for the retry, so the site may open at its home page.
- **The browser controls crash.** OMNID tries to reload the local interface once, keeping the open page views. A second failure in that process prompts a restart.
- **A workspace deletion is interrupted.** A workspace marked for deletion stays unavailable. In the workspace manager, choose **Retry deletion** to finish clearing that workspace.

Reloading a page cannot recover unsaved forms, drafts inside a website, in-page history or expired sessions. If a display goes away, OMNID adjusts saved window bounds to fit the available work area.

## First launch after upgrading

The main process acquires the profile lock, validates the existing data and installs a SQLite database inside the same Electron profile. The installation uses hard links on the profile volume. Use a local file system that supports hard links, such as NTFS. Node and Electron provide SQLite directly.

| Profile entry | Purpose |
| --- | --- |
| `workspaces.sqlite` | Version 1 metadata. Workspace and tab IDs retain their original spelling. Active selections reference their owners. |
| `workspaces.sqlite.cutover` | Records the migration so a later startup can finish an interrupted installation or reject a missing database. Keep it with the database. |
| `workspaces.sqlite.pending` | Identifies the temporary directory reserved for this profile before the first database write. Retrying an interrupted installation uses that same directory. |
| `workspaces.sqlite-journal` | SQLite may need this file to roll back an interrupted transaction. |
| `.workspaces-sqlite-*` | Temporary installation directory. Leave it in place if migration is interrupted. |
| `workspaces.json` | Earlier metadata, imported once if present. It remains unchanged and may include old names, labels, addresses or workspaces later deleted in SQLite. |

The database uses transactions and foreign keys to keep each tab with its workspace. Browser commands save their changes before closing tabs or clearing site data. An unexpected process exit leaves a startup flag set. SQLite rolls back unfinished writes when the database reopens.

If a navigation fails, the address bar keeps the retry address. A duplicate in the same workspace restores the last successful address until the retry succeeds. A move to a different workspace uses a blank fallback so it cannot bring along the previous site.

The database stores origins, workspace names and labels in plain text. Tab titles come from the restored host until the website loads. Queries, fragments and recognized sensitive paths are omitted. On Windows, ordinary paths can be protected with Electron safe storage. If decryption is unavailable, OMNID falls back to the origin. A site can use private paths the filter does not recognize.

Cookies and site data remain in Chromium's existing `persist:workspace-<UUID>` partitions. The database alone cannot recreate a signed-in profile. No cloud service, automatic backup or account inspection is involved.

## When storage is unavailable

1. Close other instances using the profile, check available disk space and make sure your user can write to the profile directory. Retry the operation after correcting the problem.
2. For an interrupted migration, reopen the same version with the original files in place. If the database is missing, corrupt or newer than this build supports, startup stops before opening any website.
3. Keep the entire profile private. Avoid deleting individual database or marker files, editing the schema, or opening the profile with the earlier JSON writer. If the problem persists, use a compatible build or seek help restoring the profile from a known good copy you control.

## Windows verification

All 81 Node tests and six [offline browser suites](../README.md#run-the-offline-checks) passed on Windows with Node.js 24.21.0 and Electron 45.8.2. The suites use disposable profiles and loopback sites.

- The Node tests cover migration, invalid schemas, rollback, protected paths, interrupted installation, failed commands and off-screen window placement.
- Chrome checked the recovery actions, error states, pinned tab announcements and keyboard controls at 640 × 420, 640 × 820 and 1280 × 820.
- `npm.cmd run test:recovery` terminates its own disposable Electron process during an open transaction. A new process checks the committed workspace, window size, tab IDs, pins, label, preference and session cookie. It verifies that no page request precedes explicit recovery, then forces the page and shell renderers to exit separately. A clean restart loads the active page automatically. A final launch checks that an unsupported database remains untouched.
- A cookie stored in the original Chromium partition before migration survives the forced restart. A delayed duplicate request verifies that the failed address reaches SQLite only after the retry succeeds.
- The earlier Electron suites cover session isolation, navigation, popup ownership, workspace changes and sign-in fixtures. A competing SQLite writer blocks deletion before site data is cleared. A second lock test blocks the window placement write during close and releases the database before shutdown so the browser can retry.

These checks simulate process failure. Physical power loss, file systems without hard links and live account migration were outside the test. The [Phase 03 manual results](phase-03.md#verification) describe the prior two-account check. Existing synchronous safe storage calls still emit Electron deprecation warnings.
