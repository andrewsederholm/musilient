#!/bin/bash
# Build the TV app inside the Android SDK container on a Docker host.
#   BUILD_HOST=myhost MUSILIENT_URL=https://music.example.com ./build.sh
# BUILD_HOST: an ssh host with Docker (unset: this machine). MUSILIENT_URL: the
# server the app opens (unset: it asks on the TV). Output: tv/musilient-tv.apk
set -e
cd "$(dirname "$0")"
dir="${BUILD_DIR:-build/musilient-tv}"
on() { if [ -n "$BUILD_HOST" ]; then ssh "$BUILD_HOST" "$1"; else bash -c "$1"; fi; }
if [ -n "$BUILD_HOST" ]; then
  ssh "$BUILD_HOST" "mkdir -p $dir"
  rsync -a --delete --exclude .gradle --exclude build --exclude 'app/build' --exclude '*.apk' ./ "$BUILD_HOST:$dir/"
  src="$dir"
else
  src="$PWD"
fi
on "cd $src && docker run --rm -v android-sdk:/opt/android-sdk -v gradle-cache:/root/.gradle -v android-keys:/root/.android -v \$PWD:/project -w /project thyrlian/android-sdk:latest bash -lc 'gradle --no-daemon -q assembleRelease ${MUSILIENT_URL:+-PmusilientUrl=$MUSILIENT_URL} 2>&1 | tail -40; ls -la app/build/outputs/apk/release/'"
if [ -n "$BUILD_HOST" ]; then rsync -a "$BUILD_HOST:$dir/app/build/outputs/apk/release/app-release.apk" ./musilient-tv.apk; else cp app/build/outputs/apk/release/app-release.apk ./musilient-tv.apk; fi
ls -la musilient-tv.apk
