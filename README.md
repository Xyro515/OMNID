# Identity Browser v0.1 — starter proof of concept
Windows-first Electron desktop browser. Install Node.js 22+ and run `npm install` then `npm start` in this folder. Use a supported, security-patched Electron version before real account use. No cloud backend.

Two initial workspaces have separate persistent Chromium partitions. Add workspaces and tabs using the two plus buttons. Navigation, tab switching, popup partition inheritance and JSON metadata restoration are implemented as starter code. The UI uses plain JavaScript/CSS instead of React to keep this proof small; SQLite, React, TypeScript, pnpm monorepo, packaging and automated tests are deferred. No lockfile is supplied. This is not a production-secure browser.

## Mandatory manual gate
1. Open a harmless website in both workspaces; verify independent site storage and same-workspace sharing using a controlled test site.
2. Restart and verify tabs and storage persist.
3. Open accounts.google.com and chatgpt.com in each workspace; verify official sign-in and popup isolation. If Google blocks Electron, stop and reassess the engine; do not bypass restrictions.
4. Verify independent logout, blocked permissions and no Node or privileged bridge in remote pages.

No live Electron or authentication testing has been performed. Popup handling and isolation need runtime verification. Workspace deletion, rename, downloads management, crash recovery and other later phases are not implemented. See docs/master-plan.md for the original roadmap.
