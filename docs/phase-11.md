# Phase 11 · Privacy and profiles

Open **Settings → Privacy** with **Ctrl+,** and choose Privacy. The heading shows the current profile and workspace. Privacy controls take effect immediately. The Save changes and Cancel buttons apply to appearance settings.

| Tool | How it works |
| --- | --- |
| OMNID Shield | Open the shield beside the address bar or use Settings > Privacy. Mode and site exceptions persist per workspace. Counts reset at restart. Select Private in a private window to manage temporary protection. |
| Private browsing | Press **Ctrl+Shift+N**. Each new window has a separate memory session shared by its tabs and popups. Ctrl+T opens another private tab, Ctrl+Tab switches tabs and Ctrl+W closes one. The pin button keeps a tab at the front until you unpin it or end the session. A private search engine change lasts only for this window. Closing the window ends that session and cancels unfinished downloads. Saved files remain on disk. |
| Browser profiles | Under **Browser profiles**, enter a unique name, create the profile and select **Switch profile**. Save work first. After confirmation, OMNID closes the windows and restarts in the selected profile. Switch back the same way. |
| Clear browsing data | Choose the last hour, last 24 hours or all time. Preview visit and finished download record counts before confirming. Site permissions are available only for all time. Escape cancels the preview. |
| Panic button | With OMNID focused, press **F12** to hide browser windows and mute pages. Press F12 again or close the cover window to restore the layout and previous mute states. Recording can continue. |

## OMNID Shield

On Android, tap the bottom toolbar shield, choose settings and save. Personal and Work keep independent choices. On Windows each private window starts fresh with Standard and uses only the bundled rules.

- **Standard** filters known ad and tracker hosts and selected ad paths. It also hides selected YouTube ad placements. Ads delivered within the video stream can still play.
- **Strict** adds analytics hosts, more request paths and generic ad element hiding. If a page breaks, allow its exact origin and reload. An origin includes the scheme, host and port.
- **Off** disables filtering. Blocked counts reflect matched requests, excluding elements hidden by CSS. Direct address navigation stays available.
- **Optional updates** contact GitHub for the domain list in `src/shield-hosts.txt` on main when enabled and on subsequent starts once the last successful refresh is at least 24 hours old. The request sends no visited addresses. GitHub can see the connection IP. Invalid or unavailable lists leave the existing protection in place. Disabling updates clears the supplemental list.

## Boundaries

- Private websites receive no browser bridge. The private window denies permission requests and has no history library, saved site grants or restored tabs. Sites and network operators can still see traffic.
- Shield filters matching requests and hides selected ad placements. It cannot prevent all tracking or DNS lookups.
- The default profile keeps its original location. Additional profiles use generated directories under `Profiles`, with independent SQLite databases and Chromium sessions. Only local profile names, identifiers and the current selection belong in the shared `profiles.json`. Profiles share a Windows user account. Anyone with access to that account can switch profiles.
- Cleaning removes the selected workspace records in a database transaction. It leaves files, bookmarks, website storage, tab navigation stacks and active downloads intact. Reload a site to apply permission changes. If records change during preview, repeat the preview.
- The cover warns when a document has been granted media access or a page is being captured. Access can outlast an actual recording. The shortcut is local to OMNID and does not hide other applications or system dialogs.

## Verification

Run `npm.cmd run test:privacy` for four loopback launches using disposable profiles. The driver substitutes a restart confirmation and launches the next process itself. It checks site blocking, workspace exceptions, private popup ownership and cleanup, hiding and restoring windows, cleaner cancellation and confirmation, independent settings, storage and workspace IDs. It also checks that an active private download blocks a switch and that a cancelled restart leaves the original profile selected. Run `npm.cmd run test:regression` for the full suite.

One local run of `npm.cmd run benchmark` on Windows build 26300 and Electron 45.8.2 measured startup at 507 ms and restoration at 554 ms. The median workspace switch took 16.53 ms and the 95th percentile took 29.97 ms. Summed working sets at 5, 20 and 50 tabs were 766, 1,913 and 2,488 MiB. Idle CPU at 50 tabs was 0.13%. Suspending 45 tabs reduced the working set to 516 MiB. Restart loaded one page for 50 tab records. Shared memory can be counted more than once.

The unsigned Windows build uses the [Phase 09 release restrictions](phase-09.md). Live sign-in, physical recording devices and registered installation remain outside the local fixture checks.
