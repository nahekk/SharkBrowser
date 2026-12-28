## What's new

- **Links from other apps open.** Clicking a link in Discord, Mail or another app only worked for the first link after Shark started. Now every link opens.
- **Downloads from other apps work.** A link to a file downloads it, and no empty tab stays behind.
- **macOS: full screen fixed.** After a full screen video, on YouTube for example, the page kept covering the tabs and the address bar. They come back now.
- **Claude Opus 5.6 and Sonnet 5.6** in Ask Claude with an API key.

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
