# Phase 02 results

OMNID uses the [full logo](../src/brand/omnid-primary.png) in the workspace manager and the [compact mark](../src/brand/omnid-mark.png) in the sidebar, new tabs and Windows window icon. Both PNGs match the supplied images byte for byte. The existing application ID, data location and partition names are unchanged.

![OMNID workspace manager showing the current workspace and color choices](phase-02-workspaces.png)

## Ownership and recovery

- A workspace owns one Chromium session named `persist:workspace-<UUID>`. Its tabs and popup descendants keep that session even when a different workspace is on screen. The manager detaches the page view while open so websites cannot cover its controls.
- A tab move takes the URL through the same path filter used for restoration. A new unpinned tab opens in the destination with fresh history. Queries, fragments and recognized sensitive paths are omitted. Other paths may contain private identifiers. Moving a tab closes the source page, so save unsent form edits first.
- Archive preserves the UUID, session and saved tab metadata. Restore makes the workspace available in the sidebar again. Closing live pages discards unsaved changes. At least one workspace always remains available.
- Deletion asks for confirmation with **Cancel** selected by default. The app saves a pending state, shuts down that workspace's tabs and popups, clears browsing data and HTTP authentication for that partition, closes connections and removes its metadata. If cleanup fails, the workspace stays unavailable and the manager offers **Retry deletion**. The browser leaves Chromium's internal directories under engine control. Reusing a name always creates a new ID.
- Existing profiles acquire default colors. Names and optional account labels are local plaintext. A label is a reminder only. Chromium manages website sign-in state separately.

## Windows checks

| Check | Result |
| --- | --- |
| Node.js 24.21.0 | 35 tests passed, including legacy profiles, invalid commands, stale destinations, profile locking, deletion failure and retry. |
| Chrome renderer | 640 and 1280 passed, including image loading, editing metadata, focus return, hiding archived items and protecting the last active workspace. |
| Electron 45.8.2 workspace suite | Three launches with a disposable profile and loopback site. The moved page used destination cookies and local storage with no source referrer, opener or history. A renamed, archived workspace restored its UUID, label, color and selection after restart. |
| Deletion and recreation | Cancellation preserved the original session. Confirmed deletion closed attached and detached pages plus a nested popup chain. The deleted partition's cookies and local storage were empty before and after restart. The survivor and a separate control session retained their markers. A new workspace with the deleted name had a new ID and empty site data. |
| Write failure | Simulated a failed metadata rename before deletion. The manager reported failure and retained the workspace, its nested popup and its site data. Node tests also covered failed edits, restoration, creation, switching and moves followed by an unrelated save. |
| Prior regressions | The Phase 00 isolation and Phase 01 tab suites each passed both launches. |
| Visual checks | Inspected the manager in Electron at desktop and compact sizes, including a window near 640 × 420. Escape closed it and returned focus to its trigger. |

The initial review caught a failed edit that could be saved later and a failed delete that looked like cancellation. Workspace changes now save before taking effect. The manager distinguishes cancelled, failed and incomplete deletions. The tests supplied the native confirmation response programmatically in a temporary profile. The live provider results remain those of [Phase 00](phase-00.md). The existing synchronous `safeStorage` warnings remain. [Phase 03](master-plan.md) covers authentication onboarding and popup handling.
