# Identity Browser — Master Development Plan

> Original desktop browser with traditional Chrome-style browsing, Opera GX-inspired visuals and independent Google account workspaces.

**Status:** Proposed architecture; implementation and authentication validation pending. **Target:** Windows 11 initially. **Name:** Working title.

## Page 01 — Product overview

Build an original application, not a fork of Floorp, Zen or Silo. Reuse an established rendering engine. Each account has a dedicated workspace in a sidebar; each workspace has multiple ordinary browser tabs, an address bar, search and navigation. Switching workspaces restores its own tabs and session. Users may browse arbitrary websites. No cloud service is required for core operation.

## Page 02 — System architecture

```mermaid
flowchart TD
 UI[React browser interface] --> IPC[Validated IPC]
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

Electron is provisional until Google and ChatGPT authentication pass. Use maintained versions and lock dependencies.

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
| IDENTITY.                                    _  []  X         |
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

Total indicative effort: 37–71 development days, assuming one AI-assisted developer. Phase 00 is a mandatory go/no-go gate; security controls begin in Phase 00, not Phase 08.

## Page 14 — Token budget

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
| Extension incompatibility | Medium | Defer broad extension support |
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

Original source code, Windows-first desktop application, traditional browsing, account workspace sidebar, multiple tabs per workspace, persistent isolated sessions, official website authentication, local metadata database, no required cloud backend, and an original Opera GX-inspired design. Electron + Chromium remains conditional on Phase 00.

**First deliverable:** v0.1 minimal authentication proof of concept. Implement two workspaces, ordinary navigation, popup inheritance and restart persistence. Record actual test results before approving further UI work.

**Open decisions:** final product name, license, engine after validation, exact dependency versions, reference hardware, distribution signing and release schedule. No repository has been created or modified; no implementation or live authentication testing has been performed.
