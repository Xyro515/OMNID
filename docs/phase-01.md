# Phase 01 results

The Windows build now supports ordinary tabs, navigation and a local new-tab page. The [README](../README.md) covers startup and shortcuts. [Phase 02](master-plan.md) covers workspace management and partition ownership.

## What persists

The existing workspace file stores the active selection, tab order and pinned state. Older tabs default to unpinned. Search engine selection is a single browser preference. New tabs open offline. A duplicate gets a new ID and its own history while retaining the original workspace's Chromium session. Restored tabs load when selected. Loading, errors and history availability stay in memory.

## Windows verification

| Check | Evidence |
| --- | --- |
| Node.js 24.21.0 | 20 tests passed, including malformed input, cross-workspace commands, stale menu actions, navigation event order, restart metadata and the separate sign-in launcher. |
| Chrome renderer at 640 and 1280 | The simulated bridge exercised inline workspace creation, address drafts, keyboard focus, history controls, the loading and failure states, crowded tabs, drag events and search selection. |
| Electron 45.8.2 workspace suite | Both launches passed with protected paths. Tabs shared synthetic cookies and local storage only within their workspace. Direct and blank popups retained the opener's partition. Notification access was denied. The site had no Node globals or privileged browser bridge. Synthetic logout left the other workspace intact. |
| Electron 45.8.2 tab suite | Both launches passed. The driver resized the window, sent keyboard events, navigated history, stopped a pending request, recovered from a failed request, duplicated a tab, enforced pinned boundaries and checked the selected tab, URL, order, pin and search preference on restart. |
| Additional keyboard checks | An Electron run with a temporary test driver verified page zoom and reset without changing the toolbar scale, entering and exiting fullscreen with F11, cycling backward and moving the selected tab by keyboard. |
| Additional local checks | Captured the rendered window at 1282 × 822 and 650 × 431. The attached page stayed aligned on maximize and restore. A temporary self-signed HTTPS fixture was rejected with `ERR_CERT_AUTHORITY_INVALID`. The certificate message appeared and the server received no HTTP request. The chosen search URL was checked by intercepting it before transmission. |

## Corrections covered by tests

- Stopping navigation after an error could leave an empty viewport. The shell now shows the prior failure again so the user can retry.
- An older blank-page event could hide a newer certificate error. The navigation tests cover that ordering.
- A successful retry could reopen as a blank tab because the failed URL already matched the live URL. The app now saves the sanitized address on recovery. The restart test exits immediately after retry to catch a missed save.
- In a crowded strip, moving the selected tab now brings it into view. Ordinary loading updates leave a focused background tab's close button in view.

## Limits

The site and storage checks used disposable profiles. The [live account results](phase-00.md) are from Phase 00. Native menu actions were tested with a simulated menu and tab dragging with synthetic events. Electron 45 still warns about synchronous `safeStorage` methods. Migrate them before upgrading to a version that removes them.
