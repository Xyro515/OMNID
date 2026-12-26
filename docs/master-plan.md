# OMNID Web Browser — Master Development Plan

> Original desktop browser with traditional Chrome-style browsing, Opera GX-inspired visuals and independent Google account workspaces.

**Windows 11 roadmap · December 2026.** Phases 00–07 are complete. [Phase 08](phase-08.md) passed offline regression testing with static analysis outstanding. [Phase 09](phase-09.md) has a tested unsigned x64 package and local update flow. Production signing and installed upgrade testing remain open.

**Opera GX feature roadmap** — [Proposed phases](#proposed-phases-10-18) · [14 priority features](#priority-features) · [Additional features](#additional-features) · [Release checks](#release-checks)

## Page 01 — Product overview

Build an original application, not a fork of Floorp, Zen or Silo. Reuse an established rendering engine. Each account has a dedicated workspace in a sidebar; each workspace has multiple ordinary browser tabs, an address bar, search and navigation. Switching workspaces restores its own tabs and session. Users may browse arbitrary websites. No cloud service is required for core operation.

## Page 02 — System architecture

```mermaid
flowchart TD
 UI[OMNID browser interface] --> IPC[Validated IPC]
 IPC --> MAIN[Electron main process]
 MAIN --> WM[Workspace manager]
 MAIN --> TM[Tab manager]
 MAIN --> DB[SQLite metadata]
 WM --> SM[Session manager]
 SM --> A[Persistent partition A]
 SM --> B[Persistent partition B]
 A --> A1[Chromium tabs A]
 B --> B1[Chromium tabs B]
 TM --> A1
 TM --> B1
```

Presentation: browser chrome and workspace sidebar. Application: commands and events. Domain: workspaces, accounts and tabs. Infrastructure: database and engine storage. Security: sandbox, permissions and validated IPC. Each workspace owns its session; each tab owns its navigation state.

## Page 03 — Technology stack

The Windows build uses Electron, Chromium, plain JavaScript and CSS, npm and the runtime’s bundled SQLite. The original proposal below records alternatives for future evaluation. The feature roadmap does not require a framework migration.

| Component | Proposed technology |
|---|---|
| Desktop and rendering | Electron, Chromium, WebContentsView |
| Interface | React, TypeScript, Tailwind CSS, Motion, Lucide |
| Services | Node.js |
| UI state | Zustand |
| Metadata | SQLite |
| Build | Electron Vite, pnpm, Turborepo |
| Testing | Vitest, Playwright |
| Distribution | Electron Builder, GitHub Actions |

Electron passed the two-workspace Google and ChatGPT checks in Phases 00 and 03. Repeat those checks after engine or sign-in changes. Keep dependencies maintained and locked.

## Page 04 — Account workspace engine

Each workspace has a permanent UUID, name, color, intended Google identity, tab list and active tab. Use a persistent engine partition named `persist:workspace-${workspaceId}`. All tabs and authentication popups within a workspace inherit that partition. Never share partitions between workspaces. Support creation, switching, renaming, archiving, restoration and confirmed deletion. Deletion closes associated views and clears only the targeted session and metadata. Moving a tab to another workspace must reopen its URL in the destination session rather than transfer credentials.

## Page 05 — Traditional browser engine

Implement ordinary tabs (create, close, reorder, duplicate, pin), back/forward/reload/stop, address bar with URL and search handling, configurable search engines, fullscreen, zoom, downloads, bookmarks, history, permissions, popup handling, developer tools and printing. Extensions and private browsing are later features; full Chrome extension compatibility is not guaranteed. Scope private browsing to ephemeral sessions.

## Page 06 — Authentication

1. Create a persistent workspace and open Google's official sign-in page.
2. User completes authentication and any verification directly on Google's website.
3. Preserve engine-managed session storage and a user-confirmed account label.
4. Open ChatGPT in the same workspace and choose Continue with Google.
5. Ensure authentication windows inherit the originating partition.
6. Repeat for a second account and verify isolation, restart persistence and independent logout.

Never collect passwords, scrape authentication tokens, copy cookies between workspaces or bypass provider restrictions. Account labels are not proof of identity. Websites may prompt for account selection or reauthentication; a workspace cannot guarantee that a user never signs into another Google account. Google may block embedded browsers. If so, stop and evaluate alternatives before polishing the UI.

## Page 07 — UI/UX design

Traditional horizontal tab bar and omnibox, left account sidebar, main website viewport, optional status bar. Workspace switching changes visible tabs, not the browser layout. Use a dark gaming-inspired visual language with original branding, accessible contrast and keyboard navigation.

| Token | Value |
|---|---|
| Background | #101014 |
| Surface | #202028 |
| Border | #34343e |
| Primary | #ff315e |
| Secondary | #9873ee |
| Success | #22bfa1 |
| Typography | Inter / system sans-serif |

Screens: new tab/home, account setup, workspace manager, settings, appearance, privacy/security, history, bookmarks, downloads, resource control, extensions and about/update.

## Page 08 — Interface wireframe

```text
+---------------------------------------------------------------+
| OMNID                                        _  []  X         |
+------+--------------------------------------------------------+
|  P   | ChatGPT   | Gmail   | New Tab   | +                    |
|  B   | <  >  Reload  [ Search or enter URL                 ]  |
|  D   +--------------------------------------------------------+
|  +   |                                                        |
|      |                 Website content                        |
|      |                                                        |
|  ⚙   |                                                        |
+------+--------------------------------------------------------+
```

P, B and D represent independent account workspaces. The plus in the sidebar creates a workspace; the plus in the tab bar creates an ordinary tab in the selected workspace. This is a static wireframe, not a live browser.

## Page 09 — Source code structure

The current project uses `src/`, `tests/`, `scripts/` and `docs/`. The larger layout below is a possible future structure.

```text
identity-browser/
├── apps/desktop/
│   ├── main/
│   │   ├── index.ts
│   │   ├── browser/        # engine, tabs, navigation, popups
│   │   ├── workspace/      # manager, store, restoration
│   │   ├── session/        # partitions, cleanup
│   │   ├── authentication/ # account metadata, auth navigation
│   │   ├── security/       # permissions, sandbox, IPC validation
│   │   ├── services/       # downloads, bookmarks, history, updates
│   │   └── ipc/
│   ├── preload/index.ts
│   └── renderer/
│       ├── components/     # sidebar, tabs, toolbar, omnibox
│       ├── pages/          # home, settings, accounts, history
│       ├── stores/
│       ├── hooks/
│       ├── themes/
│       └── App.tsx
├── packages/
│   ├── browser-core/
│   ├── workspace-core/
│   ├── session-core/
│   ├── database/
│   ├── shared-types/
│   ├── configuration/
│   └── ui/
├── tests/                 # unit, integration, auth, security, performance
├── resources/             # icons, themes, installer
├── docs/                  # architecture, development, security, testing
├── scripts/
├── .github/workflows/
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
└── README.md
```

## Page 10 — Database and storage

This table describes the original data model. The current implementation stores a local account label and sanitized navigation metadata. Future features must preserve those privacy rules.

| Table | Fields / purpose |
|---|---|
| workspaces | UUID, name, color, account label, active tab |
| accounts | Workspace ID, user-confirmed email metadata |
| tabs | ID, workspace ID, URL, title, position, pinned state |
| bookmarks | Workspace ID, URL, folder |
| history | Workspace ID, URL, visit time |
| downloads | Workspace ID, file path, status |
| permissions | Workspace ID, origin, permission, decision |
| preferences | Browser settings |
| themes | Appearance settings |
| restore_state | Window and tab state |

Use foreign keys and transactions; index workspace IDs. Keep authentication cookies and website storage in engine-managed partitions, not SQLite. Do not store raw passwords or duplicate authentication tokens. Back up metadata with explicit user consent; exclude session secrets by default.

## Page 11 — Security architecture

- Enable renderer sandbox and context isolation; disable Node integration for remote websites.
- Expose only narrow, schema-validated IPC commands to trusted browser UI; validate sender and workspace ownership.
- Reject invalid TLS certificates; never disable web security.
- Route popups to the originating workspace and validate external protocols.
- Default-deny sensitive permissions until the user approves them per origin and workspace.
- Keep engine and dependencies updated; sign release builds.
- Confirm destructive workspace deletion; avoid logging secrets.

Session partitions are not operating-system security boundaries. A compromised main process can potentially access multiple workspaces.

## Page 12 — Performance

Lazy-load restored tabs, suspend inactive renderers, preserve engine sessions, throttle supported background activity, monitor CPU/RAM, and recover from crashes. Avoid suspending active downloads, media or unsaved work without warning. Measure cold startup, workspace switch latency, memory with 5/20/50 tabs, CPU at idle and restoration time on a documented reference PC. Establish targets after baseline measurement. Hard CPU/RAM limits are advanced research items.

## Page 13 — Development roadmap

| Phase | Deliverable | Indicative days |
|---|---|---:|
| 00 | Minimal engine and Google/ChatGPT authentication proof | 3–5 |
| 01 | Window, navigation, ordinary tabs | 3–5 |
| 02 | Workspace engine and partition ownership | 4–7 |
| 03 | Authentication onboarding and popup handling | 3–7 |
| 04 | SQLite, restoration, crash recovery | 3–5 |
| 05 | History, bookmarks, downloads, permissions | 5–10 |
| 06 | Complete dark UI and customization | 5–10 |
| 07 | Performance and resource monitoring | 3–7 |
| 08 | Security hardening and regression tests | 5–10 |
| 09 | Installer, signing and updates | 3–5 |

The original estimate of 37–71 development days assumes one AI-assisted developer and covers Phases 00–09 only. Phase 00 established engine feasibility. Security checks continue through every phase.

### Proposed phases 10-18

[Phase 10](phase-10.md) is implemented in the 0.1.1 test build. Phases 11–18 remain proposed. The [priority features](#priority-features) and [additional features](#additional-features) below share these phase numbers.

| Phase | Deliverable | Starting point |
|---|---|---|
| 10 | Tab organization and split views | Workspace-owned tabs, saved order and active view |
| 11 | Privacy tools and browser profiles | Session partitions, permission controls and Phase 08 isolation tests |
| 12 | Sidebar apps and limited extension support | Workspace ownership, popup routing and explicit grants |
| 13 | Capture, media and productivity tools | Page ownership, permission checks and the workspace library |
| 14 | Optional AI assistance and translation | Sidebar panels and consent for sending selected content |
| 15 | Personalization and gaming | Appearance settings, local new tab and reduced motion |
| 16 | Resource controls | Phase 07 measurements and suspension safeguards |
| 17 | Browser VPN feasibility | Review of network routing, provider trust and failure handling |
| 18 | Device sync and sharing feasibility | Explicit device pairing, data selection and conflict handling |

## Page 14 — Token budget

These estimates cover the original Phases 00–09. The proposed follow-up phases have no token or delivery estimates yet.

| Workstream | Estimated cumulative tokens |
|---|---:|
| Technical validation | 80k–200k |
| Browser foundation | 100k–200k |
| Workspace engine | 100k–250k |
| Persistence | 80k–150k |
| Browser features | 200k–400k |
| UI | 150k–350k |
| Performance | 100k–250k |
| Security | 100k–300k |
| Testing and release | 150k–400k |
| **Total** | **1.06M–2.50M** |

Speculative planning estimates, not measured Astra usage or official subscription allowances. Use high reasoning for architecture, authentication and security; routine coding and documentation can use lower effort.

## Page 15 — Acceptance checklist

Repeat these checks for the Windows release. For later features, also run the [release checks](#release-checks) on Page 20.

- [ ] Open arbitrary websites and search from the address bar.
- [ ] Create, close and reorder normal tabs; back/forward/reload work.
- [ ] Create two persistent workspaces with distinct partitions.
- [ ] Sign in to different Google accounts using official flows.
- [ ] Sign in to ChatGPT independently in each workspace.
- [ ] Verify cookies and local storage are shared within, but not across, workspaces.
- [ ] Verify authentication popups inherit the correct partition.
- [ ] Restart and restore workspace tabs and valid sessions.
- [ ] Sign out of one workspace without affecting the other.
- [ ] Verify remote websites cannot access Node.js or privileged IPC.
- [ ] Reject invalid certificates and unauthorized permissions.
- [ ] Delete one workspace without affecting another.
- [ ] Test crash recovery and Windows installer.
- [ ] Test update mechanism and record performance benchmarks.

## Page 16 — Risks and alternatives

| Risk | Severity | Mitigation |
|---|---|---|
| Google blocks Electron | Critical | Validate first; stop if blocked |
| OAuth uses wrong partition | Critical | Workspace-aware popup tests |
| Session leakage | Critical | Automated isolation tests |
| Memory consumption | High | Lazy loading and suspension |
| Engine vulnerabilities | High | Regular security updates |
| Corrupt session metadata | High | Transactional writes and recovery |
| Extension incompatibility | Medium | Publish a tested API subset and report unsupported requirements before installation |
| Data sent to optional services | High | Require opt-in, identify the recipient and limit the payload to the selected data |
| Resource controls interrupt work | High | Test active calls, playback, downloads and unsaved edits before enabling a control |
| Installer warnings | Medium | Code signing |
| UI complexity | Medium | Modular components |

Fallbacks: CEF, WebView2 or native Chromium integration. None guarantees Google authentication; native Chromium integration is significantly more complex. Reassess feasibility before selecting a fallback.

## Page 17 — Release strategy

| Version | Scope |
|---|---|
| v0.1 | Authentication proof of concept |
| v0.2 | Workspace alpha |
| v0.3 | Browser features alpha |
| v0.5 | Visual beta |
| v0.8 | Performance beta |
| v0.9 | Security review and release candidate |
| v1.0 | Stable Windows release |

## Page 18 — Final implementation specification

OMNID is a Windows-first Electron and Chromium browser with an original interface. Each workspace owns its tabs, website sessions and library. Authentication happens on official websites. The browser works without an OMNID cloud account.

**Baseline through Phase 07.** Ordinary and pinned tabs, account workspaces, session restoration, bookmarks, history, downloads and site permissions are implemented. Settings include themes, wallpapers and quick links. The resource monitor shows CPU and memory usage and allows confirmed suspension of eligible tabs. Hard resource limits remain research.

**Open decisions** include licensing, distribution signing, release dates, extension compatibility and any external service providers. No new online service is required for the core browser.

## Page 19 — Opera GX feature roadmap

### Priority features

The three Phase 10 items are implemented in the test build. The other 11 items remain pending. Advanced items require evidence that they work safely on Windows before scheduling implementation. Opera GX names identify reference features. OMNID uses its own interface, assets and names.

#### High priority

| Phase | Feature | Acceptance check |
|---|---|---|
| 10 | Split screen | Show two tabs from the same workspace side by side. Resize the panes, change focus by keyboard and confirm the address bar and navigation follow the focused pane. Switching workspaces hides both panes. |
| 10 | Tab grouping (Tab Islands) | Name, color, collapse and reorder groups. Restart and verify membership, pinned order and selected tab. Ungroup without closing pages. |
| 10 | Search open tabs | Find tabs by title or address and activate a result with the keyboard. With identically titled tabs in Personal and Work, show and activate only results from the current workspace. |
| 11 | Ad and tracker blocking | Block test ads and trackers, show a per-site count and allow a site exception. Verify the exception stays in its workspace and disabling the rule restores a broken page. |
| 11 | Private browsing | Open a clearly marked temporary session with its own popups. After closing its last window and restarting, find no private history, cookies, permissions or restore entries. Explain that saved downloads remain on disk. |
| 12 | Custom sidebar web apps | Pin, reorder and remove a web app. Open the same app in two workspaces and verify separate sign-ins, popups and notifications. Hide the old panel on switch. |
| 12 | Extension support | List supported APIs, request the minimum permissions per workspace and reject unsupported requirements. Test install, disable, removal and denial of access to other workspaces, private sessions and browser controls. |

#### Medium priority

| Phase | Feature | Acceptance check |
|---|---|---|
| 13 | Picture-in-picture (video popout) | Float a video over another tab, control playback and return to its source. Hide the player when leaving the workspace and close it when its tab closes. |
| 13 | Screenshot tool (Snapshot) | Capture the visible page or a selected region, crop, annotate and preview locally. Verify the image excludes other panes and browser controls. Cancel without saving or uploading. |
| 14 | AI sidebar | Let the user choose a provider and preview the text or image to send. Verify a cancelled request sends nothing and switching workspaces clears the previous conversation from view. |
| 15 | Live wallpapers | Preview, apply and remove an animated new-tab background. Pause it when hidden and use a static fallback for reduced motion or battery saver. |

#### Advanced research

| Phase | Feature | Evidence required before implementation |
|---|---|---|
| 16 | CPU and RAM limiters (GX Control) | Compare requested caps with measured usage on the Phase 07 reference PC at 5, 20 and 50 tabs. Test shared processes, active calls, downloads and recovery under pressure. Label advisory thresholds separately from enforceable limits. |
| 17 | Built-in VPN | Define the browser traffic covered, provider, cost, logging policy and connection states. Test routing, DNS, disconnects and reconnection in two workspaces. Display any unprotected traffic and make disconnection behavior explicit. |
| 18 | Cross-device synchronization | Pair two devices and opt in to selected bookmarks, preferences and sanitized tab links by workspace. Test encrypted transfer, concurrent offline edits, deletion conflicts and device revocation. Exclude private tabs, credentials, cookies and authentication tokens. |

## Page 20 — Additional Opera GX features and verification

### Additional features

Vertical tabs and tab emoji are implemented in the Phase 10 test build. The remaining features are pending. The network limiter and device sharing require the corresponding feasibility checks in Phases 16 and 18. Existing quick links and manual tab suspension remain available independently.

| Phase | Feature | Acceptance check |
|---|---|---|
| 10 | Vertical tabs and tab emojis | Switch between horizontal and vertical layouts without changing selection or groups. Keep emoji labels optional and retain accessible tab names. |
| 11 | Browser profiles | Define how a profile contains workspaces. Switch between two local profiles and verify separate settings, databases and sessions after restart. |
| 11 | Browsing data cleaner (GX Cleaner) | Preview categories and time range, cancel, then confirm a targeted cleanup. Check that another workspace and downloaded files remain intact. |
| 11 | Panic Button | Use a shortcut to hide pages, popups and floating players and mute audio. Keep recording indicators visible. Restore the previous layout without deleting history or changing sign-ins. |
| 12 | Sidebar integrations | Test Discord, WhatsApp, Facebook Messenger, Telegram, Instagram, Twitch, TikTok, X, Slack, Gmail and Google Calendar individually. Offer a normal workspace tab if a service refuses a panel. |
| 13 | Music player | Test Spotify, YouTube Music and Apple Music controls where supported. Confirm the player identifies its owner and respects workspace switching and media permissions. |
| 13 | Volume booster and video or image enhancement (RGX) | Make gain and sharpening optional. Test reset, unsupported hardware and playback performance with each effect off and on. |
| 13 | Pinboards | Collect selected links, images and notes in a local workspace board. Test editing, deletion and explicit export without exposing other boards. |
| 13 | Easy Files | Offer recent downloads from the current workspace in a file picker. Require a deliberate selection and send nothing on cancellation. |
| 13 | Currency and unit conversion | Convert selected amounts, measurements and time zones. Display exchange-rate source and date. Handle stale or missing rates explicitly. |
| 14 | Browser assistant (Opera AI reference) and translation | Test ChatGPT and Gemini as optional providers for page summaries, writing assistance and image generation where supported. Support selected-text and page translation. Show the provider and content scope before each external request. |
| 15 | Speed Dial | Turn new-tab shortcuts into editable workspace tiles and folders. Verify add, reorder, removal and restoration without leaking private activity. |
| 15 | Sound and cursor customization | Control keyboard sounds, browser sound effects, background music and custom cursors separately. Verify mute, reset and keyboard focus visibility. |
| 15 | Force dark mode, shaders and mods | Allow site exceptions and reversible theme packs with validated assets. Verify readable forms, safe defaults and one-step reset. Reject executable content in theme packs. |
| 15 | Gaming hub (GX Corner) | Offer opt-in game deals, a release calendar, trailers and browser games. Keep the local new tab usable with feeds disabled or unavailable. |
| 16 | Resource-heavy tabs (Hot Tabs Killer) | Rank demanding tabs, mark shared usage and offer guarded suspension. Verify stale selections, page vetoes and protected media or downloads cannot trigger a forced close. |
| 16 | Network bandwidth limiter | Measure simultaneous transfers under a selected cap. Test calls and downloads during changes and restore normal throughput when disabled. |
| 16 | Battery saver | Reduce background activity on battery power. Compare idle CPU and energy use with the feature on and off. Keep active playback and transfers running. |
| 18 | Device sharing (Flow) | Send a selected file, link or note to a named paired device. Preview the recipient, test cancellation and reject revoked devices. Keep sharing independent of automatic sync. |

### Release checks

Run the relevant row checks above plus the following checks for each proposed phase. Record the build, Windows version and results before marking an item complete.

- [ ] In two workspaces, switch, restart and sign out independently. Check that tabs, popups, library records and permissions retain their owners. Repeat with a private session where applicable.
- [ ] Test keyboard access, Escape, focus return, reduced motion and the 640 × 420 minimum window. A failed operation must leave a usable browser and a clear retry or cancel action.
- [ ] Disable optional integrations and verify that ordinary browsing, local settings and workspace restoration still work. Check cancellation, provider refusal and offline recovery with disposable data.
- [ ] Test upgrade and interrupted writes for new stored data. Confirm deletion affects only the selected owner and explain any irreversible changes before confirmation.
- [ ] Repeat the Phase 07 resource measurements for background panels, media and visual effects. Record regressions and confirm that closing a feature stops its background work.
