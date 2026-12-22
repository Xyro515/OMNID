# Phase 03 account setup

On a new tab, choose **Account setup**. From any page, choose the person icon beside the address bar. The panel shows the current workspace. To set up another workspace, switch to it first.

![OMNID showing Google sign-in, an optional account label and ChatGPT in Personal](phase-03.png)

## How it works

- **Google** opens `https://accounts.google.com/`. **ChatGPT** opens `https://chatgpt.com/`. Each action saves a new unpinned tab in the active workspace before loading it. The provider command accepts only a matching workspace ID and one of those two provider names.
- Type a nickname and choose **Save label** to keep a local reminder. Clear the field and save to remove it. Labels appear in plain text in the profile. A label does not establish which account is signed in. Only the site can tell you that.
- OMNID keeps the website view out of the way while the setup panel is open. Press **Escape** to go back. On small windows, scroll the steps or use **Tab** to reach the last action.
- A popup stays in its original workspace even when you switch to another one. Its native title shows the site origin, workspace name and a short workspace ID. For an initially blank popup, OMNID uses the origin Chromium reports for that window. **Unknown origin** means OMNID cannot display an HTTP or HTTPS origin. Wait for a recognizable official site before entering credentials.
- Popup titles omit paths, query strings, fragments and the optional label. Changing the website's document title cannot replace the native title. Archiving a workspace closes its popups and keeps its session for later use.

## Manual check

1. Run `npm.cmd run phase03:auth`. A new test profile opens locally with **Personal** and **Work**. Later launches reuse `%LOCALAPPDATA%\OMNID Phase 03`. Treat this folder as private.
2. In **Personal**, open **Account setup**, choose **Google** and sign in on Google's own page. Return via the person icon. Optionally save a non-sensitive nickname.
3. Choose **ChatGPT**, then **Continue with Google** on ChatGPT. Check which account appears. Repeat in **Work** with a different test account.
4. Close every test window, including popups. Run the same command again and verify both sites and any saved labels in both workspaces.
5. Sign out of both sites in **Personal** only. Reload both sites in **Work** and check that they still use the second account.

If a provider refuses sign-in, stop. Record only the outcome. Keep credentials, account identifiers, codes and sign-in links private.

## Verification

The tester confirmed the Phase 03 flow in a separate profile on 22 December 2026. Personal and Work each signed in to Google and ChatGPT with different test accounts. After the first process exited, both workspaces restored correctly in a new process. The tester then signed out of both sites in Personal and reloaded both in Work. Work stayed signed in to both. The [Phase 00 results](phase-00.md) cover the earlier launcher.

The [offline suites](../README.md#run-the-offline-checks) use disposable profiles. The onboarding suite intercepts the two fixed destinations before network access and redirects them to local test pages. It tests workspace ownership and session behavior independently of provider availability.

| Windows check | Result |
| --- | --- |
| Node.js 24.21.0 | 52 tests passed. Coverage includes active workspace validation, fixed destinations, failed saves, interrupted launches and the separate manual launcher. |
| Renderer and layout | Chrome controls passed at widths of 640 and 1280 pixels. In Electron, the setup panel was checked at 1282 × 822, 642 × 820 and 642 × 422. The compact panel scrolls and Escape returns focus to the opener. |
| Keyboard input | A delayed first response previously took focus after **Ctrl+L**. The test now types in the address bar on both sides of a redirect and checks the full draft. An uninterrupted launch still focuses the new page. |
| Popup attribution | A nested popup initially showed a generic blank title even when it inherited an origin. The test now checks the inherited origin, the redirected origin, workspace renaming and a page title change while another workspace is active. |
| Electron 45.8.2 restart | Both workspaces recovered their IDs, labels, cookies and local storage. Removing a label preserved the first session. Clearing that session left the second workspace's label and synthetic session intact. |
| Earlier features | The isolation, tabs and workspace suites passed all seven launches, including protected-path restoration and deletion recovery. |

The suites still report Electron deprecation warnings for the existing synchronous safe storage calls. The tab and deletion tests deliberately trigger a failed navigation and a failed save.
