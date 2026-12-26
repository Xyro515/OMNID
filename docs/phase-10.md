# Phase 10 · Tabs and split views

Press **Ctrl+Shift+A** or use the magnifying glass beside the new-tab button. The organizer lists only tabs in the current workspace.

| Goal | Controls |
| --- | --- |
| Find a page | Type part of its title or address. Use ↑ and ↓ to choose a result, then Enter to activate it. Escape returns to the tab strip. |
| Label a tab | Choose **Organize** beside the result and select an emoji. Choose **None** to remove it. |
| Create a group | Choose an unpinned tab, enter a name, pick a color and select **Create group**. Add other tabs from their **Group** menu. Pinned tabs stay first, outside groups. |
| Change a group | Choose any member to edit the name or color. Move the group earlier or later, collapse it, or ungroup without closing pages. The active tab stays visible in a collapsed group. |
| Change layout | Choose **Vertical tabs** or **Horizontal tabs**. Each workspace remembers its choice. |
| Compare pages | Start on a web page, choose **Organize** on a second web page, then **Split with active**. Switch focus with F6 or click a pane. The address bar and navigation controls follow the focused pane. |
| Resize or exit | Drag the divider or focus it and use ← and →. Choose **End split** to return to one pane. Switching workspaces, selecting a third tab or restarting ends the split. |

## Site icons

OMNID uses the site's own icon in the horizontal and vertical tab strips, pinned tabs and tab search. It checks page icons and the site's conventional `/favicon.ico` location. Requests use the owning workspace without credentials or redirects. The shell draws a 32 × 32 pixel buffer at 16 CSS pixels. Sites without a usable icon keep a fallback.

Version 0.1.2 keeps the icon when a tab is suspended. When Windows encryption is available, OMNID saves thumbnails in batches in `tab-icons.bin` beside the workspace database. Each thumbnail matches a workspace, tab and origin. Restoring a background icon requires no page load. Tabs saved by earlier versions need a first visit to collect their icons.

## Profile compatibility

The first launch upgrades SQLite to schema v4 in a transaction. Groups, order, names, colors, collapse state, emoji and layout are stored with their workspace. Cookie partition IDs stay the same. Older builds reject v4. Keep a backup of the closed profile before upgrading if you need to go back. Restoring a backup discards later changes.

## Verification

Run `npm.cmd run test:organization` for the two-launch Electron fixture or `npm.cmd run test:regression` for the full suite. The fixtures use disposable workspaces and local sites. They check duplicate titles, live search after URL changes, compact layout, focused navigation, group restoration and icons from two origins. The storage suite exercises a failed v3 upgrade and retry.

One local benchmark during development on Windows build 26300 with Electron 45.8.2 measured a 553 ms launch and 451 ms restore. Workspace switching took 10.79 ms at the median and 12.14 ms at the 95th percentile. With 50 local pages loaded, summed working sets were 4,888 MiB and idle CPU was 0.10%. After suspending 45 pages, those readings were 882 MiB and 0.01%. Restart restored 50 records and loaded one page. Summed working sets can count shared memory more than once.

Use `npm.cmd run build:windows` followed by `npm.cmd run test:package` for the unsigned package. [Phase 09 release restrictions](phase-09.md) still apply. No registered installation, production signing, live account or external site was used for Phase 10.
