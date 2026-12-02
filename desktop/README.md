# Musilient desktop

The web app in a window, plus Chromecast / BluOS speakers driven from this
machine (for speakers away from home; at home the server drives them and
the desktop lists those too). Log in with your server's address (release builds carry none; a self-built
app can suggest one with `VITE_MUSILIENT_SERVER`).

```
npm run build -w web     # at the repo root
cd desktop && npm ci
npm start                # the shipped build
npm run dev              # against the Vite dev server on :5180
npm run dist:mac         # dmg + zip in release/
```

There is no release workflow yet (app releases come with #3): build with the
`dist:*` scripts above.
Trace log while running with `MUSILIENT_TRACE=1`: `$TMPDIR/musilient-trace.log` (tokens masked).
