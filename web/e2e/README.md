# Playback tests

Plays generated videos through the web app's player and the Windows app's player page against a real server. See "Playback tests" in [docs/DEVELOPMENT.md](../../docs/DEVELOPMENT.md).

```sh
npm run build                      # the server embeds this build
npx playwright install chromium    # once
npm run test:playback              # builds the server, starts it, runs the tests
npx playwright show-trace test-results/<test>/trace.zip   # after a failure
```

Needs Go and ffmpeg on the PATH. `BB_E2E_BINARY=/path/to/bingebandit` skips building the server, `BB_E2E_KEEP=1` keeps its data folder and log, and `BB_E2E_CHROMIUM` points at another Chromium.
