# Phase 08 · Browser hardening and regression tests

**The Windows regression suite passed on December 26, 2026.** Static analysis remains outstanding. The checks used disposable profiles and local pages on Windows build 26300, Node 24.21.0 and Electron 45.8.2.

## Run the checks

From the repository root, run `npm.cmd run test:regression`. This runs the Node tests, renderer checks and Electron suites in sequence. It stops on the first failed command. It does not run the benchmark or the manual sign-in launchers. Use `npm.cmd run test:security` for just the Phase 08 Electron test.

The HTTPS fixture uses OpenSSL from the standard Git for Windows installation or the system path. It generates a one-day self-signed certificate and keeps the key in memory. An `ERR_CERT_AUTHORITY_INVALID` message for the loopback server is expected. The test fails if the server receives an HTTP request. It also checks recovery by navigating the same tab to a normal local page. No certificates are installed and the verifier is unchanged.

## What changed

The changes below are **informational** defense-in-depth improvements. The regression checks verified each control. No exploit or account exposure was established.

The shell is the local page that draws the address bar, tabs and workspace controls. Website tabs and their popups run in separate views. The shell needs access to the browser commands. Websites do not.

| Control | Change and purpose | Evidence |
|---|---|---|
| Renderer settings | [Shared preferences](../src/main.cjs#L13) keep sandboxing, context isolation and web security on. Explicit settings disable Node integration in pages, workers and subframes, insecure active content, webviews and experimental features. This keeps policy consistent across shell, tabs and popups. | [Node preference checks](../tests/core.test.cjs#L365) and [Electron checks](../tests/phase08-driver.cjs) for a tab, child frame and popup |
| Local shell | The [content security policy](../src/index.html#L5) allows local scripts, styles and images and blocks connections, frames, workers and form submissions. The [shell session](../src/main.cjs#L1101) denies permissions and downloads before window creation. Navigation, redirects, popups and webview attachment are blocked in the shell. | [Policy checks](../tests/security.test.cjs#L27), blocked shell fetch and notification request, and a working website iframe |
| Browser commands | The [preload](../src/preload.cjs#L4) checks for the local top frame. The [main process](../src/main.cjs#L727) also requires the exact shell URL, live main frame and matching sender. [Outgoing events](../src/main.cjs#L111) go only to the ready frame. A replacement shell can request initial state before its first complete load. | Simulated wrong, detached, replaced and crashed frames, plus actual shell recovery in the recovery suite |
| Command fields | [Workspace edits and tab moves](../src/core.cjs#L211) reject extra or inherited fields. This prevents ambiguous requests as the command interface evolves. | [Shape checks](../tests/security.test.cjs#L8) and a rejected edit with unchanged workspace name over Electron IPC |

These measures follow [Electron’s security recommendations](https://www.electronjs.org/docs/latest/tutorial/security). A workspace isolates browsing sessions. All workspaces still depend on the same trusted main process and Windows user account.

## Coverage and limits

- **126 Node tests passed** across command validation, storage, permissions, recovery and launcher behavior. The renderer passed at 640 × 420, 640 × 820 and 1280 × 820, plus a reduced-motion run.
- **Nine Electron suites passed** covering session isolation, tabs, workspace operations, onboarding, recovery, the library, appearance, resources and the Phase 08 checks. Local redirects stand in for external providers. No personal profiles, live accounts or physical capture devices were used.
- **Dependency consistency** passed with `npm.cmd ls --offline --all`. The installed Electron version matched the manifest and lockfile. Published advisories were not assessed. Existing synchronous `safeStorage` calls still emit deprecation warnings.
- **Static analysis remains open.** The installed Trail of Bits Semgrep runner requires `jq`, which was unavailable. CodeQL was also unavailable. No scan or SARIF results were produced. Before release, review approved scanner coverage for both `.js` and `.cjs` files, check dependency advisories and record any follow-up.
- **Distribution** remains in Phase 09. Repeat the two-workspace sign-in check after engine or authentication changes.
