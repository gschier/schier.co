#!/bin/zsh
# The app's UI tests on a simulator, against a local site of their own:
#
#   native/scripts/ui-tests.sh <simulator udid> [SuiteTests/testName ...]
#
# Starts scripts/local-site.mjs (scratch database, email stubbed) and stops
# it after. Everything runs under nice, on four cores at most. Set SHOTS to
# a folder to keep the screenshots in, and DARK=1 for dark mode, which a
# slimmed simulator does not switch to by itself.
set -e
cd "${0:A:h}/.."
UDID=${1:?"which simulator? xcrun simctl list devices"}; shift
PORT=${PORT:-3217}

nice -n 10 node scripts/local-site.mjs --port $PORT > /tmp/schier-app-site-$PORT.log 2>&1 &
SITE_PID=$!
trap 'kill -TERM $SITE_PID 2>/dev/null; wait $SITE_PID 2>/dev/null' EXIT
until curl -sf localhost:$PORT/debug/health > /dev/null; do
  kill -0 $SITE_PID || { cat /tmp/schier-app-site-$PORT.log; exit 1; }
  sleep 1
done

xcrun simctl bootstatus $UDID -b > /dev/null
# simslim's watcher takes services away from a simulator that has just
# started, the keyboard's process with them, so wait until it has. The photo
# picker then needs Photos back, and a video.
if whence simslim > /dev/null; then
  for try in {1..24}; do
    simslim list --booted | grep $UDID | grep -q "/.* slim" && break
    sleep 5
  done
  sleep 10
  simslim enable $UDID photos > /dev/null
fi
CLIP=$(mktemp -d)/clip.mov
FFMPEG=$(cd .. && node -p "require('ffmpeg-static')")
$FFMPEG -loglevel error -f lavfi -i testsrc2=size=1280x720:rate=30:duration=3 -f lavfi -i sine=duration=3 -c:v libx264 -pix_fmt yuv420p -c:a aac $CLIP
# Pictures PhotosTests can tell apart.
PICTURES=()
for picture in red:1200x900 green:900x1200 blue:1600x900 orange:1000x1000; do
  PICTURES+=(${CLIP:h}/${picture%%:*}.jpg)
  $FFMPEG -loglevel error -f lavfi -i color=c=${picture%%:*}:s=${picture##*:} -frames:v 1 $PICTURES[-1]
done
# Photos takes a while to be ready after a simulator starts.
for try in {1..12}; do
  xcrun simctl addmedia $UDID $PICTURES $CLIP 2> /dev/null && break
  [[ $try == 12 ]] && { echo "Photos never took the test video"; exit 1; }
  sleep 5
done

ONLY=()
for name in "$@"; do ONLY+=("-only-testing:SchierCoUITests/$name"); done
[[ -n $SHOTS ]] && export TEST_RUNNER_SHOTS=$SHOTS
[[ -n $DARK ]] && export TEST_RUNNER_DARK=1
export TEST_RUNNER_SITE=http://localhost:$PORT
nice -n 15 xcodebuild -project SchierCo.xcodeproj -scheme schier.co -derivedDataPath build -jobs 4 -destination "id=$UDID" -parallel-testing-enabled NO -quiet test $ONLY
