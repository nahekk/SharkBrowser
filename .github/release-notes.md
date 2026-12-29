## What's new

- **Import from other browsers.** Bookmarks, history and extensions from Brave, Chrome, Edge, Opera, Opera GX and Vivaldi (bookmarks and history from Firefox), passwords from a CSV file, and signed-in websites through Cookie-Editor. Short animations show every step. New users see it at the first start; it's also in Settings > Import.
- **Spaces.** Separate sets of tabs, each with its own sign-ins.
- **Vertical tabs.** Turn them on in Settings > Appearance.
- **Split view.** Two pages next to each other in one window.
- **Command palette.** Ctrl+Shift+P (Shift+Cmd+P on macOS) finds tabs, bookmarks, history, settings and commands.
- **Reading mode.** F9 (Option+Cmd+R on macOS), or the book icon in the address bar, shows just the article.
- **Better wallpapers.** Images on the new tab page are sharp now. Add as many as you like, move, zoom, dim and adjust each one, or let them change by themselves.
- **New Settings,** in a liquid glass style.

Fixed:

- A copied password is cleared from the clipboard after 30 seconds again.
- **Paste and go** and copying a screenshot to the clipboard work again.

## Download

| System | File |
| --- | --- |
| **Windows** 10 / 11 (64-bit) | `Shark-Setup-{{version}}.exe` |
| **macOS** on Apple silicon (M1 and later) | `Shark-{{version}}-arm64.dmg` |
| **macOS** on Intel | `Shark-{{version}}-x64.dmg` |
| **Linux**: Ubuntu, Debian, Mint, Pop!_OS | `Shark-{{version}}-amd64.deb` |
| **Linux**: Fedora, openSUSE, RHEL | `Shark-{{version}}-x86_64.rpm` |
| **Linux**: any other distribution | `Shark-{{version}}-x86_64.AppImage` |

Installed copies of Shark update themselves on Windows and Linux (the .deb and .rpm ask for your password to install the update). On macOS, Shark tells you when a new version is out and opens this page.

### First start

- **Windows**: SmartScreen may say "Windows protected your PC" because the installer is not code-signed. Click **More info > Run anyway**.
- **macOS**: Shark is not notarized by Apple yet. Drag Shark to Applications and open it. If macOS says it can't check the app, open **System Settings > Privacy & Security**, scroll down and click **Open Anyway**. You only do this once.
- **Linux (.deb / .rpm)**: install with your software center, or `sudo apt install ./Shark-{{version}}-amd64.deb` / `sudo dnf install ./Shark-{{version}}-x86_64.rpm`.
- **Linux (AppImage)**: make it executable (`chmod +x Shark-{{version}}-x86_64.AppImage`) and run it.

The `.zip`, `.blockmap` and `latest*.yml` files are used by the auto-updater; you don't need to download them.
