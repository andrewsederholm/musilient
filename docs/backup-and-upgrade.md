# Backups and upgrades

## What to back up

Only the state folder, `/data` in the container (`./data` next to your
compose file in the examples). It holds the database (accounts, sign-ins,
likes, playlists, listening history, lyrics, task settings), profile
pictures and imports. It grows with the library and its history: about
1.7 GB for 27,000 songs with lyrics and a few years of listening.

Everything else can be rebuilt:

- `CACHE_DIR`'s `heads`, `transcodes`, `songs` and `models` folders (song
  heads, transcodes, cached songs, the lyric aligner's model) refill on their
  own. Its `art` folder also holds artwork found online, so keep that one.
  If you left `CACHE_DIR` at the default it lives inside `/data` and the
  command below skips the rebuildable parts.
- Your music is your own and Musilient never needs it backed up for its sake.
  With `SAVE_TO_LIBRARY=1` it also holds found lyrics and artwork, which are
  in the database too.

The database is SQLite in WAL mode, so copy it while the server is stopped
(a copy taken mid-write can miss the last changes):

```
docker compose stop musilient
tar czf musilient-$(date +%F).tar.gz --exclude=data/heads --exclude=data/transcodes \
    --exclude=data/songs --exclude=data/models data
docker compose start musilient
```

It takes a second or two; a nightly cron job is enough. To restore, stop the
server, put the folder back, start it.

## Upgrading

```
docker compose pull
docker compose up -d
```

The database updates itself on start. What changed is in the
[commit history](https://github.com/andrewsederholm/musilient/commits/main).

The database only moves forward: once a newer Musilient has updated it, an
older one is not guaranteed to work with it. To be able to go back, take a
backup before upgrading.

### Pinning a version

`:latest` follows every push to main. To upgrade on your own schedule, pin a
build by its commit tag and change it when you want to move:

```yaml
    image: ghcr.io/andrewsederholm/musilient:sha-<full commit sha>
```

Only the slim amd64 image is published; build the GPU one yourself
(`docker build --target gpu`).

## Coming from Slopify

Musilient started as Slopify and renamed everything, with no automatic
migration. To move an existing Slopify install over:

1. Back up `./data` (see above).
2. Stop it: `docker compose down`.
3. Rename the database, and its `-wal` / `-shm` files if they are there:
   ```
   cd data
   mv slopify.db musilient.db
   [ -f slopify.db-wal ] && mv slopify.db-wal musilient.db-wal
   [ -f slopify.db-shm ] && mv slopify.db-shm musilient.db-shm
   ```
4. In the compose file, set `image:` to `ghcr.io/andrewsederholm/musilient:sha-<commit>`
   and rename any `SLOPIFY_*` variables to `MUSILIENT_*` (the brain's
   `SLOPIFY_URL` is now `MUSILIENT_URL`).
5. Start it: `docker compose up -d`, then check `docker compose logs`.

After the switch everyone signs in once more (the browser keys were renamed),
offline downloads in the web app refill, the phone apps are new apps
(`com.musilient`) and need a fresh install, and Home Assistant finds the
server again as `_musilient._tcp`.

## Moving to another machine

Copy the state folder (and `CACHE_DIR`'s `art` if it is separate) across and
start Musilient there with your music mounted at `/music`. Songs are known by
their audio, not their path, so likes, playlists and history carry over even
if the files moved or were retagged. Then update `PUBLIC_URL` if you set it,
and in Home Assistant use **Reconfigure** on the Musilient entry to give it the
new address.
