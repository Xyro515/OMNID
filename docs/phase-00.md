# Phase 00 results

**Decision pending.** Continue with Electron only after both provider flows pass. The checks below used synthetic data. No provider account was accessed.

| Check | Result |
| --- | --- |
| Node 24.21.0 on Windows | 12 unit tests passed |
| Chrome 159 at widths 640 and 1280 | Passed with a simulated bridge. Checked inline workspace creation, keyboard focus, tab commands, toolbar commands, and literal title text. |
| Main process with simulated Electron events | Passed checks for rejecting other IPC senders and frames, choosing a session for nested popups, and handling corrupt metadata. These checks used substitutes for Electron. |
| Installed Electron | Blocked before launch. No local Electron module or standalone executable was available. No dependencies were installed. |
| Actual storage, popups, navigation, remote isolation and permissions | Pending the [Electron test](../tests/electron-driver.cjs) |
| Official Google and ChatGPT sign-in, restart, and independent logout | Pending manual verification |

## Review follow-up

The reviewer identified the following issues in the first implementation. Locations refer to the code before correction.

| Finding | Severity and location | Evidence and impact | Mitigation and verification |
| --- | --- | --- | --- |
| Popup could focus another workspace | Medium, `src/main.cjs:83,110,185` | A simulated Ctrl+L in an old popup sent one focus request after switching. The user could navigate in the wrong account. | Limit the shortcut to the shell and visible tab. Reproduced before the fix. The regression test now expects zero focus requests from popups and hidden tabs. |
| Private paths in restore data | Medium, `src/core.cjs:56` | A synthetic invitation path survived snapshot and restore. Local readers could see invitation links. | Keep the origin, omit recognized sensitive paths, and protect ordinary paths with OS storage when available. Tested with simulated storage. Actual Windows encryption remains unverified. |
| Silent retention of damaged state | Medium, `src/main.cjs:49` | Each malformed file received another randomly named backup. Legacy URL details could remain on disk. | Stop startup, show recovery instructions, and leave the damaged file untouched. Tested with invalid JSON and invalid workspace references. |
| Incorrect restart expectation | Low, `tests/electron-driver.cjs:93,96,103` | The test required a full path even when safe storage was unavailable. A correct restore to the site root would fail. | Check storage availability on both launches. All four simulated availability combinations passed. Real Electron remains untested. |

Review covered the application code and local tests. The Trail of Bits Semgrep runner requires `jq`, which was unavailable. CodeQL was unavailable. There are no scanner or SARIF results.

## Manual decision procedure

Use a supported, patched Electron runtime. Run `npm.cmd run test:electron` first. Stop if either launch fails.

1. Use a dedicated test profile. Open Google's official sign-in page in **Personal**. Sign in directly on the site.
2. Open ChatGPT in the same workspace. Choose **Continue with Google**. Check the account shown on the provider's site and the resulting ChatGPT account.
3. Repeat in **Work** with a different test account. Check that each popup uses the expected account.
4. Switch between both workspaces and open a second tab in each. Confirm the sessions stay distinct.
5. Close all windows and restart with the same profile. Check tab selection and both signed-in sessions.
6. Sign out in **Personal**. Reload **Work** and verify its Google and ChatGPT sessions remain active.

If either provider blocks the browser, stop and reassess the engine. Do not bypass the restriction. Record only the build, date, step, and outcome. Omit account identifiers, screenshots of sign-in pages, callback URLs, cookies, and credentials.
