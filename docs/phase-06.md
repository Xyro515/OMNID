# Phase 06 · Appearance and new tabs

Open **Settings** with **Ctrl+,** or the gear in the sidebar. Changes appear immediately in the preview. Choose **Save changes** to keep them or press **Esc** to discard them. **Restore defaults** previews the original appearance until you save.

![Midnight browser theme with a teal accent and the Orbit wallpaper](phase-06.png)

| Section | Controls |
| --- | --- |
| Appearance | Choose Graphite, Midnight or Plum. Pick a color, change tab spacing or reduce motion. |
| New tab | Choose Twilight, Aurora, Orbit or Plain. Use a 12-hour or 24-hour clock, or hide the clock and date. Show or hide site shortcuts. |
| Privacy | Open the current workspace’s site permissions, history or downloads. Save or cancel appearance edits first. |
| About | View the Chromium version used by this installation. |

**Customize** on a new tab goes directly to wallpaper settings. The illustrated backgrounds are drawn locally. Search and account setup remain available when the clock and shortcuts are hidden. Use Tab to reach each group, arrow keys to choose a theme or color and Space to toggle switches. Windows’ reduced-motion preference takes precedence.

## Profiles and upgrades

Appearance belongs to the current OMNID profile. It is shared by its workspaces. Each workspace keeps its own color, tabs, Library records, cookies and site storage.

The first launch upgrades a valid version 1 or 2 database to version 3 in a transaction. Older releases refuse a version 3 database. If you need to return to an older release, keep a private backup of the complete closed profile before upgrading. Restoring that backup loses changes made since the backup.

The settings panel accepts a fixed set of options. The main process validates them and commits them together. If a save fails, the panel keeps the draft open for retry. Cancel restores the last saved appearance.

## Offline verification

- `npm.cmd test` checks schema upgrades, rollback, invalid options and independent saves.
- `npm.cmd run test:renderer` checks compact and desktop layouts, contrast, preview, cancellation, retry, keyboard focus and reduced motion.
- `npm.cmd run test:appearance` opens Settings from a loopback page, checks shortcut isolation, holds a SQLite write lock to force a failed save, retries, then relaunches the same disposable profile in the other workspace. It checks workspace history, settings persistence and reset.

The [full test list](../README.md#run-the-offline-checks) covers navigation, workspace and popup isolation, sign-in fixtures, recovery and Library operations. These checks use synthetic data.
