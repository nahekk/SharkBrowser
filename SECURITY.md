# Security policy

Please report security problems privately through
[GitHub Security Advisories](https://github.com/nahekk/SharkBrowser/security/advisories/new)
instead of opening a public issue.

Include the Shark version (Settings → About Shark), your operating system, and steps to reproduce.
We aim to reply within a few days.

Shark gets Chromium security fixes by updating Electron (castLabs' build, which adds Widevine). The
[Update Chromium](.github/workflows/update-chromium.yml) workflow checks for a new release every day.
