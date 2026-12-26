# Phase 12 · Personalization and gaming

OMNID 0.1.5 is an unsigned Windows test build. Press **Ctrl+,** to open Settings. Use **Save changes** to apply a draft or **Escape** to discard the preview.

## New tab

- **Speed Dial** supports up to 40 shortcuts per workspace. Add a name and public HTTP or HTTPS address. Give related shortcuts the same folder name. Use the arrows to move a shortcut or × to remove it. The first shortcut determines the folder position. Restore original links replaces the draft with the five built-in links. Turn on **Show quick links** to display them.
- **Live wallpaper** adds a moving star layer to the wallpaper and its preview. The layer stops when the document is hidden, when the surface is covered or when reduced motion or battery power is detected.
- **Game hub** is off by default. Turn it on to show a new-tab button. Play Lights offline or open [deals](https://store.steampowered.com/specials/), the [release calendar](https://www.releases.com/calendar/games/daily), [trailers](https://www.youtube.com/channel/UCJx5KP-pCUmL9eZUv-mIcNw) or [browser games](https://itch.io/games/platform-web) in the current workspace. Online content requires a connection. The hub never polls those services.

## Appearance

- **Page colors & theme packs** includes two packaged presets. Nightfall combines a dark page style, blue accent and neon arrow. Ember uses a warm filter and precision cursor. The browser theme and accent apply across this profile. Page effects and the cursor belong to the current workspace. Use **Reset effects** to return to the default palette, cursor and page colors.
- Force dark and the warm or monochrome filter apply to regular tabs. If a site becomes hard to read, open Settings on that page, select **Use original colors here** and save. Each exception applies to one exact origin. Custom scripts, CSS and downloadable packs are unsupported.
- **Sounds, music & cursor** controls browser keyboard and button feedback independently. Page keystrokes stay inside the page. Choose a local MP3, WAV or Ogg file up to 25 MB for looping playback. Playback controls take effect immediately. The track clears when changing workspaces or restarting. Mute affects interface sounds and the player. **Restore defaults** clears the track immediately and resets customization in the draft, preserving Speed Dial tiles.

## Storage and testing

The first launch migrates SQLite versions 1–4 to version 5. Older builds cannot read the upgraded database. Keep a backup made while the browser is closed if you need to downgrade. Public shortcut URLs, names, folders and exception origins are stored locally in plain text. Avoid sensitive values. URLs with credentials, queries, fragments or sensitive routes are rejected. Archiving preserves these settings. Deleting the workspace removes them. Private windows retain their built-in shortcuts and never load workspace personalization.

Use `npm.cmd run test:appearance` for the two-launch Electron fixture. It covers a locked database, retry, workspace separation, restart, dark styling and a site exception. `npm.cmd run test:renderer` exercises compact layouts, editing, sound controls, the game and simulated motion and battery preferences. `npm.cmd run test:regression` includes both tests.

## Windows verification

On Windows build 26300 with Node 24.21.0 and Electron 45.8.2, the corrected build passed 172 Node tests, four renderer configurations and the Electron suites. A disposed frame interrupted the first privacy run. The privacy suite passed separately and the full regression passed on retry. A silent WAV fixture checked local selection and clearing on workspace change. Physical audio output, battery transitions and external gaming services remain unverified.

The unsigned MSI passed extraction checks on all 115 files. Four isolated launches confirmed separate profiles and cookie persistence. The update verifier rejected the unsigned build. No installation or signing was performed.

One loopback benchmark on a Ryzen 7 7445HS with 7.27 GiB usable RAM measured 555 ms startup, 480 ms lazy restore and 11.46 ms median workspace switching (14.55 ms at p95). Summed process working sets were 1,150 / 2,935 / 6,484 MiB at 5 / 20 / 50 loaded tabs and 1,189 MiB after suspending 45 of 50 tabs. Restoring 50 tabs loaded one page and used 672 MiB. Shared pages can count more than once. These results describe the fixture on this machine.
