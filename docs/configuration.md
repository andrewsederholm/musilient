# Configuration

Everything is set in the environment (the `environment:` block in compose;
`server/src/config.ts` has the details). Music at `/music`, state in `/data`.
Task schedules and per-task settings live in the app (Settings › Tasks); the
environment values for them only seed the defaults.

Addresses (`PUBLIC_URL`, `LIDARR_URL`, `SLSKD_URL`, `SOULARR_URL`, `BRAIN_URL`): `http://` in front is optional, Musilient adds it. Type `https://` yourself if the service really uses it.

| Env | Default | What it does |
| --- | --- | --- |
| `PUID` / `PGID` | `1000` / `1000` | The user the server runs as. The container makes `/data` and `CACHE_DIR` belong to it on start; give it read access to your music (and write access if `SAVE_TO_LIBRARY=1`) |
| `HOST` | `0.0.0.0` | Listen address |
| `PORT` | `8080` | Listen port |
| `MUSIC_DIR` | `/music` | The library (may be a NAS mount) |
| `CONFIG_DIR` / `DATA_DIR` | `/data` | Database, avatars, imports — small, precious. `CONFIG_DIR` wins if both set |
| `CACHE_DIR` | = `CONFIG_DIR` | Song heads, transcodes, artwork sizes — rebuildable, put it on an SSD |
| `HEADS` | `1` | Copy the first seconds of every track into the cache at scan; `0` disables |
| `HEAD_SECONDS` | `5` | Length of those heads |
| `TRANSCODE_CONCURRENCY` | `4` | Songs allowed to start transcoding at once (a slot is free again once the song is startable); twice this many encodes may be alive. Extra requests wait up to 20 s, then get a 503 the player retries. Raise it toward the core count on a big box. |
| `UV_THREADPOOL_SIZE` | Node's `4` | Node's file thread pool. With the library on a NAS, `16` keeps slow reads for the transcoder from queueing covers and the database behind them. |
| `TRANSCODE_CACHE_GB` | `60` | HLS transcode cache cap; nightly trim drops oldest-used |
| `SAVE_TO_LIBRARY` | `0` | `1` writes found lyrics and artwork into `MUSIC_DIR` (`.lrc` sidecars, `<album>/cover.jpg`, `<artist>/artist.jpg`) so they travel with your files. Needs the library writable by `PUID`; if it is not, the server says so and keeps them to itself |
| `SONG_CACHE_GB` | `0` | Whole songs copied to cache before playing; `0` = off |
| `SCAN_ON_BOOT` | `1` | Full library walk at boot |
| `SCAN_PAUSE_MS` | `0` | Pause between files during a scan (gentle on a NAS) |
| `INCOMING_DIR` | (unset) | Ingest: new music lands here (SSD) and is moved to `NAS_DIR` |
| `NAS_DIR` | = `MUSIC_DIR` | Ingest destination |
| `INGEST_EVERY_MIN` | `10` | Ingest sweep interval |
| `INGEST_SETTLE_MIN` | `10` | A file must be this old before it moves |
| `INGEST_DELETE` | `0` | Delete emptied incoming folders |
| `INGEST_DELETE_SETTLE_MIN` | `60` | Folder quiet this long before deletion |
| `PUBLIC_URL` | this machine's LAN address | Address speakers fetch audio from, e.g. `http://<server's LAN address>:8080`. Worked out on its own with host networking (the log says which); set it if that guess is wrong |
| `ADMIN_USER` / `ADMIN_PASS` | `admin` / `admin` | First account; password change forced on first login |
| `ADMIN_EMAIL` | (unset) | The first account's email. Its owner's first single sign-on (below) links to that account instead of making a new one. Only fills an empty email: once one is set, change it in Settings › Account email (admins, with their password) |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | (unset) | Single sign-on with OpenID Connect (Authentik, or any provider): all three set adds a sign-in button to the web app. Issuer for Authentik: `https://<authentik>/application/o/<app slug>/`. Register `<PUBLIC_URL>/api/auth/oidc/callback` as the redirect URI (`PUBLIC_URL` must be the address people use). A first sign-on links to the account with the same email, else makes a new account named after the person's username. Password sign-in keeps working |
| `OIDC_USER_GROUP` | `musilient-users` | Only members of this provider group get in; others see "waiting for approval". Empty = anyone the provider signs in |
| `OIDC_ADMIN_GROUP` | `musilient-admins` | Members are made admins at sign-in (nobody is demoted). Empty = none |
| `OIDC_BUTTON_LABEL` | `Sign in with Authentik` | The button's text |
| `LOG_LEVEL` | `info` | Fastify log level |
| `TRUST_PROXY` | `1` | How many proxy hops to trust for the client IP (`true`/`false`/hop count). Keep `1` behind a single nginx; rate limits key on the resulting IP. |
| `LOGIN_RATE_MAX` | `10` | Login attempts per IP per minute |
| `LOGIN_BLOCK_AFTER` | `5` | Failed sign-ins from one IP (within `LOGIN_BLOCK_MINUTES`) that block it for good. `0` = off |
| `LOGIN_BLOCK_MINUTES` | `10` | The window for `LOGIN_BLOCK_AFTER` |
| `RATE_MAX` | `600` | All API requests per IP per minute |
| `SPEAKERS` | `1` | Speaker discovery: Chromecast, BluOS, Sonos / DLNA, AirPlay, Roku (needs host networking in Docker); `0` = off |
| `CLIAIRPLAY` | bundled | Path to the `cliairplay` binary outside the Docker image; without it AirPlay speakers are not offered |
| `MDNS` | `1` | Announce the server on the LAN (`_musilient._tcp`) so Home Assistant finds it; `0` = off |
| `BLUOS_GROUPS` | `musilient` | BluOS speakers are grouped only by Musilient's speaker groups; a group made elsewhere (the BluOS app) is unlinked within a minute. `keep` leaves those alone |
| `SOURCE_URL` | this repository | The source code link every app shows in Settings › About; point it at your fork if you run a modified Musilient (the AGPL asks you to offer your users its source) |
| `LANGUAGE` | `auto` | The app's language for everyone: `en`, `es`, `fr`, `de`, `it`, `pt-BR`, `nl`, `pl`, `ru`, `uk`, `tr`, `sv`, `da`, `nb`, `fi`, `cs`, `ja`, `ko`, `zh-CN`, `zh-TW`, `id`, `vi`. `auto` follows each browser or phone. Anyone can still pick their own in Settings › Language |
| `SERVER_NAME` | `Musilient on <host>` | Name the announced server is shown under (`Musilient` on Docker's default network) |
| `DEMO` | `0` | `1` makes a public try-it-out server: no sign-in form, every visitor gets a guest account of their own with a copy of the admin's playlists, likes and history. Guests can play, like and make playlists; settings, scans, accounts and uploads are refused. Idle guests are removed after a day |
| `SLSKD_URL` / `SLSKD_API_KEY` / `SLSKD_DOWNLOADS_DIR` | (unset) | slskd for Upgrade to FLAC and Fetch songs (chart and pulled-playlist songs, one at a time; see Tasks); all three are needed |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | (unset) | A Spotify app's client credentials (developer.spotify.com), to read playlists people and labels make: the TikTok Viral chart and Pull playlists. Spotify's own playlists are closed to outside apps |
| `BRAIN_KEY` | (unset) | Turns on the [brain](../brain/README.md): a recommender on your GPU for smart shuffle, autoplay and radio. The same value on the brain. Its rules live in Settings › Admin › Tasks › Brain |
| `BRAIN_URL` | `http://127.0.0.1:8097` when `BRAIN_KEY` is set | Where the brain is, when it isn't on this machine. Unset key or down brain = Musilient's own mixes |
| `BRAIN_TIMEOUT_MS` | `1500` | How long to wait for the brain before using Musilient's own mix |
| `BRAIN_DAILY_MIXES` | `0` | `1`: Home's Daily Mixes fill up with songs that *sound* like the artist's (the brain's CLAP audio embeddings) instead of similar artists and genres. Needs the brain on; any mix it can't answer in time is made the usual way |
| `LIDARR_URL` / `LIDARR_API_KEY` | (unset) | Lidarr integration (discographies, requests, downloads page) |
| `LIDARR_ROOT` | `/music` | The library as Lidarr's container sees it |
| `LIDARR_QUALITY_PROFILE` / `LIDARR_METADATA_PROFILE` | (blank) | Profiles for artists Musilient adds; blank = Lidarr's first |
| `LIDARR_SEARCH_ON_REQUEST` | `0` | `1`: a request also fires Lidarr's indexer search immediately |
| `THEAUDIODB_KEY` | `123` | TheAudioDB key for wide artist photos (artist page banners); `123` is its free public key, empty turns it off. A `backdrop.jpg` / `fanart.jpg` in the artist's folder is used first |
| `ENRICH_EVERY_H` | `1` | Fetch lyrics & artwork interval |
| `TASKS_WANTED_TARGET` | `25` | Cap on what background chores put on Lidarr's wanted list |
| `DISCOVERY_PER_RUN` | `10` | Albums per Discover run |
| `BACKLOG_EVERY_H` / `BACKLOG_PER_RUN` / `BACKLOG_ARTISTS_PER_RUN` | `6` / `10` / `5` | Fill-in-discographies pace |
| `FLAC_PER_RUN` | `40` | Upgrade-to-FLAC tracks per run |
| `DOWNLOADS_INDEXER_FALLBACK` | `1` | Watch downloads searches Lidarr's own indexers once before giving up on an album Soulseek never found (`0` = Soulseek only) |
| `ALIGN_MODEL` | `turbo` | Whisper model that lines lyrics up (gpu image) |
| `ALIGN_PYTHON` / `ALIGN_SCRIPT` | gpu image paths | Where the aligner lives, if you run it outside the gpu image |

## Two-step sign-in

Accounts that sign in with a password can turn on two-step sign-in in
**Settings › Two-step sign-in**: after the password, the web app asks for a
6-digit code from an authenticator app (Bitwarden, 1Password, Google
Authenticator…). Setup shows a QR code and the setup key to copy, then ten
one-time recovery codes; keep those somewhere safe. Accounts that only use
single sign-on get their second step from the provider instead.

While it is on, the phone apps and Home Assistant can't sign in to that
account with a password (they have no code step yet). Devices already
signed in stay signed in.

Lost the authenticator and the recovery codes? Turn it off from the server;
the password stays as it was:

```sh
docker exec musilient node server/dist/reset-2fa.js <username>
```


### Blocked addresses (built-in fail2ban)

Five failed sign-ins (wrong password, unknown user or wrong code) from one
IP within ten minutes block that IP for good: every request from it gets
`403`, also after a restart. Each failed sign-in and each block is in the
log (`docker logs musilient`). Behind a proxy this needs the real visitor
IP (`TRUST_PROXY`), or the block hits the proxy, which means everyone.

See and lift blocks from the server, then restart:

```sh
docker exec musilient node server/dist/unblock-ip.js --list
docker exec musilient node server/dist/unblock-ip.js <ip>
docker restart musilient
```
