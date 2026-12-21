# Phase 00 results

**Passed on December 22, 2026.** Proceed to Phase 01 with Electron. The Windows runtime checks and the tester's two-account checks passed on Electron 45.8.2. Repeat the sign-in checks after engine upgrades or changes to provider sign-in flows.

| Check | Result |
| --- | --- |
| Node 24.21.0 on Windows | 13 tests passed, including manual profile setup, interruption recovery and single-instance behavior with a simulated lock |
| Chrome 159 at widths 640 and 1280 | Passed with a simulated bridge. Checked inline workspace creation, keyboard focus, tab commands, toolbar commands, and literal title text. |
| Main process with simulated Electron events | Passed checks for rejecting other IPC senders and frames, choosing a session for nested popups, and handling corrupt metadata. These checks used substitutes for Electron. |
| Electron 45.8.2 | Installed locally and pinned in the npm lockfile. The Windows archive matched the SHA-256 value in the Electron package. |
| [Electron test](../tests/electron-driver.cjs) | Passed both launches. Same-origin cookies and local storage were shared within one workspace and separate in the other. Direct popups and blank popups used the opener's session. Back, forward, reload, active tab selection, and protected path restoration passed. |
| Remote access and permissions | The local site and popups had no Node globals or privileged browser bridge. The notification request was denied. Removing synthetic data in one workspace left the other intact. |
| Certificate rejection | A separate loopback probe failed with `ERR_CERT_AUTHORITY_INVALID` (−202) for a self-signed certificate. No HTTPS page content was served. |
| Manual launcher | Two offline Electron launches in a temporary directory kept the same workspace IDs and initial provider tabs. The dedicated interactive window opened separately. |
| Google and ChatGPT sign-in | Passed by tester report. Both workspaces signed in correctly with the official flows. |
| Restart with live accounts | Passed by tester report. After the app restarted with the same profile, Personal and Work each restored their tabs and remained signed in to the correct Google and ChatGPT accounts. |
| Independent logout with live accounts | Passed by tester report. The tester signed out of ChatGPT and Google in Personal, then reloaded both sites in Work. Work remained signed in to both. |

The Windows driver originally exited before startup. Separating the URL from Electron options with `--` fixed the launch. The popup check now waits for `did-stop-loading` while a load is active. The earlier listener could miss the completion event.

Electron 45 reports deprecation warnings for the synchronous `safeStorage` methods. Protected paths restored successfully on this build. Migrate to the asynchronous APIs before moving to a version that removes those methods.

## Review follow-up

The reviewer identified the following issues in the first implementation. Locations refer to the code before correction.

| Finding | Severity and location | Evidence and impact | Mitigation and verification |
| --- | --- | --- | --- |
| Popup could focus another workspace | Medium, `src/main.cjs:83,110,185` | A simulated Ctrl+L in an old popup sent one focus request after switching. The user could navigate in the wrong account. | Limit the shortcut to the shell and visible tab. Reproduced before the fix. The regression test now expects zero focus requests from popups and hidden tabs. |
| Private paths in restore data | Medium, `src/core.cjs:56` | A synthetic invitation path survived snapshot and restore. Local readers could see invitation links. | Keep the origin, omit recognized sensitive paths, and protect ordinary paths with OS storage when available. Verified by unit tests and protected-path restoration on Windows. |
| Silent retention of damaged state | Medium, `src/main.cjs:49` | Each malformed file received another randomly named backup. Legacy URL details could remain on disk. | Stop startup, show recovery instructions, and leave the damaged file untouched. Tested with invalid JSON and invalid workspace references. |
| Incorrect restart expectation | Low, `tests/electron-driver.cjs:93,96,103` | The test required a full path even when safe storage was unavailable. A correct restore to the site root would fail. | Check storage availability on both launches. Four simulated combinations and a protected-path Electron restart passed. |
| Interrupted profile setup | Low, `scripts/phase00-auth.cjs:26` | A failed first write could leave incomplete metadata and prevent startup. | Flush the new state to a temporary file and rename it under the profile lock. The interruption regression and two isolated launches passed. |
| Outdated startup instructions | Low, `README.md:19` | The previous instructions named Electron 39 and could lead testers to the ordinary profile. | Document the locked version and the separate manual command. Verified against package.json and the installed binary. |

Review covered the application code and local tests. The Trail of Bits Semgrep runner requires `jq`, which was unavailable. CodeQL was unavailable. There are no scanner or SARIF results.

## Manual decision procedure

Use a supported, patched Electron runtime. Run `npm.cmd run test:electron` first. Stop if either launch fails.

1. Run `npm.cmd run phase00:auth` from the project directory. Select **Personal** (PE) and sign in directly on Google's official page.
2. Open ChatGPT in the same workspace. Choose **Continue with Google**. Check the account shown on the provider's site and the resulting ChatGPT account.
3. Repeat in **Work** (WO) with a different test account. Check that each popup uses the expected account.
4. Switch between both workspaces and open a second tab in each. Confirm the sessions stay distinct.
5. Close all test windows, including popups. Run `npm.cmd run phase00:auth` again. Check tab selection and both signed-in sessions.
6. Sign out of ChatGPT and Google in **Personal**. Reload both sites in **Work** and verify that both sessions remain active.

If either provider blocks the browser, stop and reassess the engine. Do not bypass the restriction. Record only the build, date, step, and outcome. Omit account identifiers, screenshots of sign-in pages, callback URLs, cookies, and credentials.
