<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Shark logo">
</p>

<h1 align="center">Shark</h1>

<p align="center">A fast, private and good-looking browser built on the latest Chromium.</p>

<p align="center">
  <a href="https://github.com/nahekk/SharkBrowser/releases/latest"><b>Download for Windows, macOS and Linux</b></a>
</p>

<p align="center">
  <img src="docs/screenshots/new-tab.png" width="860" alt="Shark's new tab page with Shields statistics, a search box and favorites">
</p>

Shark is a daily-driver browser in the spirit of Brave: clean, quick and private by default, without
crypto, ads or accounts. It blocks trackers and ads out of the box, runs Chrome extensions, plays
Netflix and other DRM-protected video, has private windows with Tor, and can ask Claude about the page
you're reading.

## Features

- **Latest Chromium.** Shark runs on [castLabs' Electron](https://github.com/castlabs/electron-releases)
  (Electron with Widevine), which follows Chromium's stable channel. A workflow checks for new releases
  every day, so Chromium security fixes reach users quickly (see [Updates](#updates)).
- **Shark Shields.** Blocks trackers, ads and annoyances (Standard or Aggressive), upgrades connections to
  HTTPS with automatic fallback, sends Global Privacy Control and prevents WebRTC IP leaks. You can lower
  Shields for a single site from the shield icon.
- **Cookie containers.** Cookies that other companies set on a site stay inside that site, so an ad network
  can't recognize you on the next one. Embedded sign-ins and players keep working, unlike with blocking
  (which you can pick instead).
- **Cookie editor** in the toolbar: see, edit, delete, export and import the cookies of the current site
  (JSON, `cookies.txt` or a `Cookie` header).
- **Chrome extensions** from the Chrome Web Store, with a toolbar menu to pin them, and automatic updates.
- **Netflix, Disney+ and other DRM-protected video** play through Widevine. Services that check for a
  VMP signature need a signed build (see [Widevine and VMP signing](#widevine-and-vmp-signing)).
- **Passwords and autofill.** Saves and fills passwords and addresses from an encrypted vault (protected by
  the system keychain, or by a master password you set).
- **Private windows** keep history, cookies and site data in memory and delete them when the last private
  window closes.
- **Private windows with Tor** send all traffic through the Tor network to hide your IP address. They
  have their own session, no extensions, no search suggestions and no Ask Claude, and support `.onion` sites.
- **Tabs the way you like them:** groups, pinning, muting, hover cards with memory use, tab search,
  a memory saver that puts unused tabs to sleep, and dragging tabs between windows.
- **Vertical tabs.** Move the tabs to the side of the window, where their titles stay readable.
- **Spaces.** Separate sets of tabs, each with its own cookies and sign-ins, so a work and a private account
  can be open on the same website at once.
- **Split view.** Two pages side by side in one window, with a divider you can drag.
- **Command palette** (Ctrl+Shift+P) that finds tabs, bookmarks, history, settings and commands.
- **Reading mode** (F9) that shows only the article, in the font, size, width and colors you choose.
- **Volume booster** up to 500%, per site or per tab.
- **New tab page** with Shields statistics, favorites you can drag to reorder, most visited sites, a clock,
  and backgrounds. Add your own wallpapers, move, zoom, dim and adjust each one, or let them rotate.
- **Personalization:** themes, accent colors, fonts, density, tab style and corner shapes.
- **Ask Claude.** A side panel that can summarize or explain the current page, or answer anything else.
  Use your own Claude account (Free, Pro or Max) or an API key. Optional, off in Tor windows, and the page
  is sent only when you ask.
- **Downloads you can drag** from the toolbar onto a website or into another app.
- **Import from your old browser.** Bookmarks, history and extensions from Brave, Chrome, Edge, Opera, Opera GX,
  Vivaldi, Chromium and (bookmarks and history) Firefox. Passwords come from the CSV file that browser exports, and
  signed-in websites from a Cookie-Editor export; short animations show each step. Shark never decrypts another
  browser's data.
- **Everything else a browser needs:** address bar suggestions, bookmarks bar and manager, history,
  downloads, find in page, zoom, site permissions, screen sharing, printing, screenshots, QR codes,
  and secure DNS.
- **Feels native everywhere:** the Windows title bar buttons, macOS traffic lights and full menu bar,
  and Linux packages that integrate with the desktop.
- **English and Polish.** Switch in Settings → Appearance → Language.

<p align="center">
  <img src="docs/screenshots/settings.png" width="420" alt="Shark settings">
  <img src="docs/screenshots/tor-window.png" width="420" alt="A private window with Tor">
</p>

## Install

Download the latest version from [Releases](https://github.com/nahekk/SharkBrowser/releases/latest).

| System | File |
| --- | --- |
| Windows 10 / 11 (64-bit) | `Shark-Setup-<version>.exe` |
| macOS on Apple silicon (M1 and later) | `Shark-<version>-arm64.dmg` |
| macOS on Intel | `Shark-<version>-x64.dmg` |
| Ubuntu, Debian, Mint, Pop!_OS | `Shark-<version>-amd64.deb` |
| Fedora, openSUSE, RHEL | `Shark-<version>-x86_64.rpm` |
| Any other Linux | `Shark-<version>-x86_64.AppImage` |

**First start**

- **Windows:** SmartScreen may say "Windows protected your PC" because the installer is not code-signed
  yet. Click **More info → Run anyway**.
- **macOS:** Shark is not notarized by Apple yet. Drag Shark to Applications and open it. If macOS says it
  can't check the app, open **System Settings → Privacy & Security**, scroll down and click
  **Open Anyway** (once). From the Terminal, `xattr -dr com.apple.quarantine /Applications/Shark.app`
  does the same.
- **Linux:** install the `.deb` or `.rpm` with your software center, `sudo apt install ./Shark-*.deb`
  or `sudo dnf install ./Shark-*.rpm`. The AppImage runs anywhere: `chmod +x Shark-*.AppImage` and start it.
  On distributions that restrict user namespaces (Ubuntu 24.04 and later), the `.deb` keeps Chromium's
  sandbox working; the AppImage then runs without it (Settings → About Shark shows a warning).

To make Shark your default browser, open **Settings → Get started → Make default**.

Shark updates itself on Windows and Linux. On macOS it tells you when a new version is out (installing
updates in place needs an Apple Developer ID signature, which the builds don't have yet).

## Build from source

You need [Node.js](https://nodejs.org) 22.12 or newer and git.

```sh
git clone https://github.com/nahekk/SharkBrowser.git
cd SharkBrowser
npm install
npm run fetch-tor   # optional: downloads and verifies Tor for private windows with Tor
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Runs Shark from source |
| `npm run check` | Syntax and translation checks (runs in CI) |
| `npm run icons` | Renders the app icons from `assets/logo.svg` |
| `npm run vmp:mac` | Makes the Widevine signatures for macOS builds ([details](#widevine-and-vmp-signing)) |
| `npm run fetch-tor` | Downloads the Tor expert bundle into `vendor/tor/` and verifies its SHA-256 |
| `npm run dist:win` / `dist:mac` / `dist:linux` | Builds installers into `dist/` |
| `node scripts/smoke.mjs` | Starts the build in `dist/` with a throwaway profile and checks that it works |
| `node scripts/links.mjs` | Opens links and a download in that build the way other apps do |
| `node scripts/fullscreen.mjs` | Takes a page in and out of full screen and checks that the tabs come back |

Command-line flags: `shark --private` opens a private window and `shark --tor` opens a Tor window.
Any URL you pass opens in a new tab. `shark --user-data-dir=<folder>` uses a separate profile, and in
development `SHARK_USER_DATA=<folder> npm start` does the same.

### Widevine and VMP signing

Widevine works in every build, but Netflix, Disney+ and other services that require
[VMP](https://github.com/castlabs/electron-releases/wiki/EVS) only play in builds signed by castLabs' EVS
service (Windows and macOS; Linux doesn't need it). To sign your own builds, create a free EVS account and
sign in once:

```sh
python -m pip install --upgrade castlabs-evs
python -m castlabs_evs.account signup    # or: reauth, when the sign-in expires
```

`npm run dist:*` then signs automatically ([build/hooks/vmp.js](build/hooks/vmp.js)). `SHARK_VMP=skip`
builds without a signature, `SHARK_VMP=require` fails the build when signing fails.

The macOS signature covers only Electron's own framework, so it can be made once per Electron version on any
computer. `npm run vmp:mac` makes it for both Mac architectures and prints the commands that hand it to the
release workflow.

### Releasing

Push a version tag (`npm version patch && git push --follow-tags`). The
[Release](.github/workflows/release.yml) workflow builds Windows, macOS and Linux, tests each build, and
uploads everything to a draft release. Publish the draft, and installed copies of Shark update.

For a release with news, describe it in [whatsnew.js](src/renderer/pages/newtab/whatsnew.js): Shark shows it
once on the new tab page after the update.

Optional repository secrets for the workflow: `SHARK_VMP_MAC_ARM64` and `SHARK_VMP_MAC_X64` (from
`npm run vmp:mac`) or `EVS_ACCOUNT_NAME` and `EVS_PASSWD` (VMP signing),
`CSC_LINK` and `CSC_KEY_PASSWORD` (code signing), and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and
`APPLE_TEAM_ID` (macOS notarization). Without them builds are VMP-unsigned, macOS builds are signed ad hoc
and Windows builds are unsigned.

## Updates

Shark updates in two layers:

1. **Shark itself** checks GitHub Releases 15 seconds after start and every 4 hours, downloads updates in
   the background and installs them on restart (Settings → About Shark).
2. **Chromium** comes with Electron. The [Update Chromium](.github/workflows/update-chromium.yml) workflow
   checks castLabs' Electron releases every day and opens a pull request when a newer one is out. Merging
   it and releasing ships the new Chromium to everyone.

## Ask Claude

The first time you open Ask Claude, you pick how to connect it (and can switch later):

- **Your Claude account.** The panel shows claude.ai itself, signed in the way you are in a tab, so it uses
  your plan and its limits. The buttons above it put a question and the text of the current page into the
  message field; you read it and send it. Model and effort are picked in claude.ai's own menu.
  (Anthropic doesn't let other apps use a subscription through the API, which is why this is the real site.)
- **An API key**, billed per use. Shark's own chat uses the [Claude API](https://docs.claude.com) with Claude
  Opus 5.5 by default; the model and effort switch is in the message box. The key is encrypted with the
  operating system's key store and never exposed to web pages. Instead of a key you can sign in once with
  `ant auth login`, or set `ANTHROPIC_API_KEY`, before starting Shark.

Everything goes straight from your computer to Anthropic, only when you send a message. The text of the
current page is included only when you add it (account) or while the page toggle in the message box is on (key).

## What Shark connects to

Shark makes no requests of its own except:

- **Filter lists** for Shields, from the Ghostery adblocker project, refreshed every 3 days.
- **Update checks** to GitHub Releases.
- **The Widevine component**, downloaded and kept up to date by Chromium's component updater.
- **Extension updates** from the Chrome Web Store, for extensions you installed.
- **Search suggestions** to your search engine while you type in the address bar (can be turned off;
  always off in Tor windows).
- **Site icons** for pages you visit in normal windows.
- **Anthropic** (claude.ai or the API), only when you use Ask Claude.

There is no telemetry, no account and no sync.

## Keyboard shortcuts

On macOS, use ⌘ instead of Ctrl; the menu bar lists every shortcut.

| Shortcut | Action |
| --- | --- |
| Ctrl+T / Ctrl+W / Ctrl+Shift+T | New tab / close tab / reopen closed tab |
| Ctrl+N / Ctrl+Shift+N / Alt+Shift+N | New window / private window / private window with Tor |
| Ctrl+Shift+W | Close window |
| Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1…9 | Switch tabs |
| Ctrl+Shift+A | Search tabs |
| Ctrl+L | Focus the address bar |
| Ctrl+F, Ctrl+G | Find in page, next match |
| Ctrl+D / Ctrl+Shift+B / Ctrl+Shift+O | Bookmark page / show bookmarks bar / bookmarks |
| Ctrl+H / Ctrl+J | History / downloads |
| Ctrl+Shift+E | Extensions |
| Ctrl+Shift+L | Ask Claude |
| Ctrl+Shift+S | Screenshot |
| Ctrl+Shift+Delete | Clear browsing data |
| Ctrl+ + / Ctrl+ − / Ctrl+0 | Zoom in / out / reset |
| Alt+← / Alt+→ | Back / forward |
| F11, F12 | Full screen, developer tools |

## How it's built

```
src/
  main/        Electron main process: windows, sessions, Shields, Tor, extensions, Widevine,
               passwords, downloads, permissions, updates, Ask Claude, settings, menus, IPC
  preload/     Bridges: one for the browser UI, one for Shark's own pages (shark://…)
  renderer/
    browser/   The browser UI: tabs, address bar, menus, panels
    pages/     shark://newtab, settings, history, bookmarks, downloads, extensions, passwords
    shared/    Design tokens, icons, helpers
    locales/   en.json, pl.json
build/         Packaging: icons, macOS entitlements, installer and signing hooks
scripts/       Icons, Tor download, checks, smoke test
```

- Each tab is a sandboxed `<webview>` with context isolation. Websites get no Node.js and no access to
  Shark's APIs; only `shark://` pages get a small, allow-listed IPC bridge, and the main process checks
  the sender of every call again.
- Normal, private and Tor windows each use their own session. The Tor session's proxy is set before
  anything loads, so nothing leaks around Tor.
- Shields is a single `webRequest` pipeline built on
  [`@ghostery/adblocker`](https://github.com/ghostery/adblocker), with cosmetic filtering on top.
- The Claude API key and saved passwords stay in the main process.

## Limitations

Electron isn't a full Chrome. Known gaps:

- **No Google Safe Browsing**; Shields blocks known malware domains from its filter lists instead.
- **No sync** between devices.
- **Some extensions don't work**, especially ones that rely on Chrome APIs Electron lacks (for example
  side panels or `chrome.identity`).
- **Google sign-in depends on Google's policy for Chromium-based apps.** Shark sends a plain Chrome
  User-Agent everywhere except Google sign-in (`accounts.google.com`, `accounts.youtube.com`). There it
  identifies itself as `Shark/<version> Chrome/<version> Electron/<version>`, because Google refuses
  sign-in from apps that present themselves as Chrome ("This browser or app may not be secure").
  If Google changes that policy, sign-in can break until Shark adapts ([src/main/useragent.js](src/main/useragent.js)).
- **Cookie containers stop cookies, not every kind of tracking.** Companies can still guess who you are from
  your IP address, and a company recognizes you across its own sites when you are signed in there.
- **Shark with Tor is not Tor Browser.** It hides your IP address but doesn't have Tor Browser's
  anti-fingerprinting protections. If your safety depends on anonymity, use Tor Browser.
- Builds are **not code-signed** yet, so Windows SmartScreen and macOS Gatekeeper warn on first launch,
  and macOS doesn't install updates in place.

## Contributing

Issues and pull requests are welcome. Run `npm run check` before sending a PR, and add new UI strings to both
`src/renderer/locales/en.json` and `pl.json`. Security reports: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Tor is distributed under its own license, included with each Tor bundle. Widevine is a
Google component that Chromium downloads at run time; it is not part of this repository.
