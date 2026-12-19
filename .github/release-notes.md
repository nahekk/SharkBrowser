## What's new

- **Ask Claude with your own account.** Sign in to Claude in the side panel and use your subscription, or add an API key. With a key, the model and effort switch is right in the message box.
- **Cookie containers.** Cookies set by other companies stay inside the site you're on, so ad networks can't follow you from shop to shop.
- **Cookie editor** in the toolbar: see, edit, export and import the cookies of the current site.
- **Drag files out of Downloads** onto a website or into another app.
- **macOS: Widevine is signed**, for Netflix, Disney+, Spotify and other services with protected video.
- **macOS: full screen fixed.** Tabs and the address bar come back after you leave a full screen video.
- Pages that don't set a background are readable in dark mode.
- Shark shows what's new on the new tab page after every update.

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
