# vendor/tor

Tor binaries for private windows with Tor. They are not committed to git.

```sh
npm run fetch-tor                                    # for this computer
npm run fetch-tor -- --platform darwin --arch arm64  # for another target
```

The script downloads the official *Tor expert bundle* (only the `tor` daemon, not Tor Browser) from
`dist.torproject.org`, checks it against the release's `sha256sums-signed-build.txt`, and unpacks it to
`vendor/tor/<os>-<arch>/` (`win-x64`, `mac-arm64`, `mac-x64`, `linux-x64`, …).

When packaging, electron-builder copies `vendor/tor/${os}-${arch}` into the app's `resources/tor`.
If the folder is missing, the build still works, but Tor windows show “Tor isn't installed”.

Tor is distributed under its own license (3-clause BSD); see the `docs/` folder of each bundle.
