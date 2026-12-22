# Phase 07 · Resource monitor

Press **Shift+Esc** or choose the pulse icon in the sidebar. The monitor shows overall OMNID usage and lists tabs in the current workspace. Press **Esc** to return to the browser.

![OMNID resource monitor with active, pinned, inactive and suspended tabs](phase-07.png)

## Free memory

Choose **Suspend** on an inactive page and review the warning. **Cancel** is the default. A page that asks to stay open can still stop suspension. Save edits first. Closing a page releases its renderer state, including forms, scroll position and back/forward history. A shared process may stay alive.

A moon marks a suspended tab. Choose **Open** in the monitor or select the tab to load it again. OMNID makes a new GET request in the same workspace session. Cookies and site storage remain available subject to the site’s own policies. Unsaved page content cannot be recovered this way.

OMNID only suspends tabs with your approval. Active, pinned, loading, blank, failed and unloaded tabs are ineligible. OMNID also protects tabs with detected playback, page capture or an open popup, and blocks suspension throughout a workspace during a download. It skips addresses that would change under the browser’s safe reopen rules, including links with queries or fragments. A page can have unsaved work without reporting it.

If OMNID grants a page access to the camera or microphone, that document stays protected even when silent. Navigating within the document retains protection. A full reload creates a new document. You can close the monitor while a page is responding to an approved suspension. Closing the monitor does not cancel the pending request.

## Read the figures

- CPU uses Electron’s process samples. The first reading needs an interval. A dash indicates an unavailable value.
- Memory is the sum of process working sets in MiB. Shared pages can count multiple times. Tab figures describe the page’s main renderer process. A shared renderer is marked **Shared**.
- Browser totals also include other workspaces, the interface, popups, GPU and utility processes. Adding the visible tab rows will generally give a different number.
- The monitor refreshes every two seconds while open. Each trend uses its own scale. Closing the monitor discards the chart samples. There is no polling timer in the main process.

## Measurements

Run `npm.cmd run benchmark` from the project directory. It creates a disposable profile, loads static loopback pages in two workspaces, and relaunches Electron with the same profile. It automatically accepts the suspension prompts only for its own fixture pages. It never opens a personal profile.

Reference machine on 22 December 2026 — AMD Ryzen 7 7445HS, 12 logical processors, 7.27 GiB of usable RAM, Windows build 26300, Node 24.21.0 and Electron 45.8.2. The tables show medians across three runs, with ranges in parentheses.

| Measurement | Milliseconds |
| --- | ---: |
| Fresh process and profile to loaded shell with selected tab | 439 (436–535) |
| Switch between loaded workspaces, median of 20 switches | 14.35 (12.93–14.82) |
| Switch between loaded workspaces, 95th percentile | 23.2 (19.85–25.28) |
| Relaunch with 50 saved tabs to active page ready | 569 (510–572) |

| Session | Pages loaded | Processes | Working set, MiB | Idle CPU, % |
| --- | ---: | ---: | ---: | ---: |
| 5 tabs | 5 | 9 | 771 (769.92–774.77) | 0.03 (0.03–0.03) |
| 20 tabs | 20 | 24 | 2095.14 (1934.81–2100.61) | 0.14 (0.14–0.15) |
| 50 tabs | 50 | 54 | 4209.39 (2394.04–4657.37) | 0.09 (0.08–0.11) |
| 50 tabs, 45 suspended | 5 | 9 | 660.59 (539.09–830.32) | 0.01 (0–0.07) |
| 50 restored | 1 | 5 | 407.75 (407.25–414.26) | 0.03 (0.03–0.03) |

Suspending 45 of the 50 tabs reduced the median summed working set by **84%**. All 50 tab records remained available after relaunch. Only the selected page loaded.

After adding the microphone and camera safeguards and fixing monitor dismissal, a separate verification run showed a **72%** decrease from 2,950 to 820 MiB. The shell opened in 509 ms, workspace switches took 11.65 ms at the median and 13.98 ms at the 95th percentile, and restore took 602 ms. All 50 tab records were present with one page loaded. This run is separate from the three runs summarized above.

The fresh start measures elapsed time from process launch. Windows disk caches were left intact. Switch timing ends when the expected view is attached and the shell marks the selected workspace. Restore waits for the active loopback page to finish loading. The driver allows one second to settle, then measures CPU for three seconds at each tab count with the monitor closed.

For comparison, one pre-change run on `4c6d9f9` took 1,496 ms to launch and 576 ms to restore. It switched in 12.93 ms at the median and 22.17 ms at the 95th percentile. Working sets at 5, 20 and 50 tabs were 660, 1,739 and 2,207 MiB. Idle CPU readings were 0.04%, 0.14% and 0.15%. This single baseline is too small to establish a change in startup or switch speed. Memory pressure, OS caching and other applications affect the results.

### Reference targets

For repeat runs on this PC, investigate median startup above 2 seconds, restore above 1 second, switch p95 above 50 ms, idle CPU above 1% or less than a 50% drop in summed working set after 45 suspensions. These are provisional targets for this fixture. Real sites can use substantially different resources. OMNID uses Chromium background throttling and imposes no hard CPU or memory caps.

### Checks

`npm.cmd run test:resources` exercises the keyboard shortcut, native view detachment, workspace isolation, stale consent, a live transfer, muted video, popup protection, a page veto, restart and same-session reload. It simulates a delayed unload, invokes the permission handler for a silent microphone request and substitutes responses to native dialogs. No physical devices are requested. Page capture has mock coverage. The renderer suite checks compact layouts, selection focus, timer cleanup, shared processes and retry after a failed sample.
