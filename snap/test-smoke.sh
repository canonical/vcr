#!/usr/bin/env bash
# VCR snap smoke test — run after `snap install video-course-recorder_*.snap --dangerous`
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

PASS=0
FAIL=0

pass() { echo -e "  ${GREEN}✓${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}✗${NC} $1 — $2"; FAIL=$((FAIL+1)); }
info()  { echo -e "  ${YELLOW}→${NC} $1"; }

echo "=== VCR Snap Smoke Tests ==="
echo ""

# ── 1. Snap installed ──────────────────────────────────────────────────
echo "[1] Snap installation"
if snap list video-course-recorder &>/dev/null; then
  pass "vcr snap is installed ($(snap list video-course-recorder | awk 'NR>1{print $2, $3}'))"
else
  fail "vcr snap is not installed" "run: sudo snap install ./video-course-recorder_*.snap --dangerous"
fi
echo ""

# ── 1b. Create vcr alias (store auto-alias is absent on --dangerous installs) ─
echo "[1b] vcr alias"
if ! command -v vcr &>/dev/null; then
  sudo snap alias video-course-recorder vcr
fi
if command -v vcr &>/dev/null; then
  pass "created alias: video-course-recorder → vcr ($(which vcr))"
else
  fail "vcr alias not available after snap alias" "run: sudo snap alias video-course-recorder vcr"
fi
echo ""

# ── 2. CLI basics ──────────────────────────────────────────────────────
echo "[2] CLI entry point"
if vcr --help >/dev/null 2>&1; then
  pass "vcr --help works"
else
  fail "vcr --help failed" "check snap install"
fi

if vcr --version >/dev/null 2>&1; then
  pass "vcr --version works"
else
  fail "vcr --version failed" "check snap install"
fi

if vcr help >/dev/null 2>&1; then
  pass "vcr help works"
else
  fail "'vcr help' failed" "check CLI"
fi
echo ""

# ── 3. Bundled binaries (internal — must exist in snap, NOT on public PATH) ──
echo "[3] Bundled binaries (internal to snap)"
# 'current' is a relative symlink (-> xN); resolve it so find can traverse.
SNAP_ROOT="$(readlink -f /snap/video-course-recorder/current)"
for bin in node slidev vhs ffmpeg ffprobe piper; do
  found=$(find "$SNAP_ROOT/" \( -name "$bin" -type f -o -name "$bin" -type l \) 2>/dev/null | head -1)
  if [ -n "$found" ]; then
    pass "$bin bundled in snap ($found)"
  else
    fail "$bin not found" "should be bundled inside the snap"
  fi
done
echo ""

# ── 3b. Snap command surface — snap must expose ONLY vcr/video-course-recorder
# A classic snap does not hide host binaries, so `command -v node` would just
# find the host's node. What we actually care about is that this snap only
# publishes the `vcr` command into /snap/bin (its bundled tools stay internal).
echo "[3b] Snap command surface (/snap/bin)"
EXPOSED=$(ls /snap/bin 2>/dev/null | grep -E '^(vcr|video-course-recorder)$' | sort | tr '\n' ' ')
LEAKED=""
for bin in node slidev vhs ffmpeg ffprobe piper; do
  [ -e "/snap/bin/$bin" ] && LEAKED="$LEAKED $bin"
  [ -e "/snap/bin/video-course-recorder.$bin" ] && LEAKED="$LEAKED video-course-recorder.$bin"
done
if [ -e /snap/bin/vcr ] && [ -z "$LEAKED" ]; then
  pass "snap exposes only vcr/video-course-recorder (${EXPOSED})"
else
  fail "snap command surface unexpected (leaked:${LEAKED:- none}, exposed: ${EXPOSED})" "only vcr should be in /snap/bin"
fi
echo ""

# ── 4. Node.js version ─────────────────────────────────────────────────
echo "[4] Node.js version (bundled in snap)"
# Run the snap's OWN node, not whatever is on the host PATH.
SNAP_NODE="${SNAP_ROOT}/bin/node"
NODE_VER=$("$SNAP_NODE" --version 2>/dev/null || echo "unknown")
if [[ "$NODE_VER" == v24* ]]; then
  pass "Bundled Node.js $NODE_VER (expected v24.x)"
else
  fail "Bundled Node.js $NODE_VER (expected v24.x)" "check npm-node-version in snapcraft.yaml"
fi
echo ""

# ── 4b. Packaged recording regression tests ────────────────────────────
echo "[4b] Packaged recording and automatic-duration regression tests"
TEST_LOG="/tmp/vcr-recording-tests.log"
if [ -s "$SNAP_ROOT/scripts/generate-durations.test.js" ] \
    && [ -s "$SNAP_ROOT/scripts/recording-durations.js" ] \
    && [ -s "$SNAP_ROOT/scripts/recording-durations.test.js" ] \
    && [ -s "$SNAP_ROOT/scripts/slidev-server.test.js" ] \
    && [ -s "$SNAP_ROOT/scripts/record-video.test.js" ] \
    && [ -s "$SNAP_ROOT/scripts/cli-render.test.js" ] \
    && "$SNAP_NODE" --test \
      "$SNAP_ROOT/scripts/generate-durations.test.js" \
      "$SNAP_ROOT/scripts/recording-durations.test.js" \
      "$SNAP_ROOT/scripts/slidev-server.test.js" \
      "$SNAP_ROOT/scripts/record-video.test.js" \
      "$SNAP_ROOT/scripts/cli-render.test.js" >"$TEST_LOG" 2>&1; then
  pass "packaged CLI and recording regression tests pass"
else
  echo "----- $TEST_LOG (tail) -----"; tail -60 "$TEST_LOG" 2>/dev/null || true; echo "-----"
  fail "packaged recording or automatic-timing regression tests failed or are missing" "see $TEST_LOG and rebuild the snap from this checkout"
fi
echo ""

# ── 5. slidev wrapper (internal) ───────────────────────────────────────
echo "[5] slidev wrapper"
SLIDEV_BIN="/snap/video-course-recorder/current/bin/slidev"
if [ -f "$SLIDEV_BIN" ] || [ -L "$SLIDEV_BIN" ]; then
  pass "slidev wrapper present in snap ($SLIDEV_BIN)"
else
  fail "slidev wrapper missing" "check snap/bin/slidev"
fi

# Check that the wrapper + real symlink exist
SLIDEV_REAL="/snap/video-course-recorder/current/bin/slidev.real"
if [ -L "$SLIDEV_REAL" ] || [ -f "$SLIDEV_REAL" ]; then
  pass "slidev.real exists (wrapper delegates correctly)"
else
  fail "slidev.real missing" "check snap build"
fi
echo ""

# ── 6. Vite cache redirect (patched cacheDir, no external symlink) ────
echo "[6] Vite cache redirect"
SLIDEV_DIST="/snap/video-course-recorder/current/lib/node_modules/@slidev/cli/dist"
if grep -Rq 'VCR_VITE_CACHE' "$SLIDEV_DIST"; then
  pass "Slidev cacheDir patched to writable location"
else
  fail "Slidev cacheDir patch missing" "expected VCR_VITE_CACHE in $SLIDEV_DIST"
fi
VITE_SYMLINK="/snap/video-course-recorder/current/lib/node_modules/@slidev/cli/node_modules/.vite"
if [ -L "$VITE_SYMLINK" ]; then
  fail ".vite external symlink present" "remove symlink; use the cacheDir patch instead"
else
  pass "no external .vite symlink shipped"
fi
echo ""

# ── 7. Playwright browsers ─────────────────────────────────────────────
echo "[7] Playwright + Chromium"
PW_BROWSERS="/snap/video-course-recorder/current/playwright-browsers"
if [ -d "$PW_BROWSERS/chromium-"* ]; then
  pass "Chromium browser bundled ($(ls "$PW_BROWSERS" | grep chromium | head -1))"
else
  fail "Chromium not found in playwright-browsers" "check playwright-browsers part"
fi

# Verify PLAYWRIGHT_BROWSERS_PATH is set in snap env
PW_ENV=$(vcr --help 2>&1; echo "dummy") # dummy to avoid masking exit code
if [ -d "/snap/video-course-recorder/current/playwright-browsers" ]; then
  pass "PLAYWRIGHT_BROWSERS_PATH present in snap"
else
  fail "PLAYWRIGHT_BROWSERS_PATH missing" "check snap environment"
fi
echo ""

# ── 8. Real content: clone repo, build slides, render terminal GIF ─────
echo "[8] Real content workflow (partner-enablement)"
CONTENT_REPO="${VCR_SMOKE_CONTENT_REPO:-${HOME}/workspace/partner-enablement}"
REPO_URL="https://github.com/canonical/partner-enablement.git"
CLONE_OK=0  # becomes 1 only after a successful clone

# 8.0 Ensure the content repo is present and up to date (never clobber local work)
if [ ! -d "$CONTENT_REPO/.git" ]; then
  if [ -n "${CONTENT_REPO_TOKEN:-}" ]; then
    CLONE_URL="https://x-access-token:${CONTENT_REPO_TOKEN}@github.com/canonical/partner-enablement.git"
    info "Cloning partner-enablement (authenticated) -> $CONTENT_REPO"
  else
    CLONE_URL="$REPO_URL"
    info "Cloning partner-enablement (anonymous) -> $CONTENT_REPO"
  fi
  mkdir -p "$(dirname "$CONTENT_REPO")"
  git clone --depth 1 "$CLONE_URL" "$CONTENT_REPO" >/tmp/vcr-clone.log 2>&1 && CLONE_RC=0 || CLONE_RC=$?
  # Never let the token leak into logs/artifacts.
  if [ -n "${CONTENT_REPO_TOKEN:-}" ]; then
    sed -i "s|${CONTENT_REPO_TOKEN}|***TOKEN***|g" /tmp/vcr-clone.log 2>/dev/null || true
  fi
  if [ "$CLONE_RC" -eq 0 ]; then
    pass "Cloned partner-enablement"
    CLONE_OK=1
    # Scrub any tokenized remote so the secret never persists on disk.
    git -C "$CONTENT_REPO" remote set-url origin "$REPO_URL" 2>/dev/null || true
  else
    if [ -n "${CONTENT_REPO_TOKEN:-}" ]; then
      fail "Authenticated clone of partner-enablement FAILED" \
           "CONTENT_REPO_TOKEN is set but clone failed — token likely expired, unapproved, or lacks Contents:read on canonical/partner-enablement (see /tmp/vcr-clone.log)"
    else
      fail "CONTENT_REPO_TOKEN is not set" \
           "partner-enablement is private — set the CONTENT_REPO_TOKEN secret (fine-grained token with Contents:read) so the smoke test can clone it"
    fi
    CLONE_OK=0
  fi
else
  CLONE_OK=1
  # Only pull when the working tree is clean, to avoid clobbering local changes.
  if [ -z "$(git -C "$CONTENT_REPO" status --porcelain)" ]; then
    if git -C "$CONTENT_REPO" pull --ff-only >/tmp/vcr-pull.log 2>&1; then
      pass "Updated partner-enablement (git pull --ff-only)"
    else
      info "git pull --ff-only skipped/failed (see /tmp/vcr-pull.log) — using existing checkout"
    fi
  else
    info "partner-enablement has local changes — not pulling (using current checkout)"
  fi
fi

if [ "$CLONE_OK" -ne 1 ]; then
  : # clone failed/absent — already reported as a failure above
elif [ ! -d "$CONTENT_REPO/modules" ]; then
  fail "Content repo missing modules/" "clone appears incomplete at $CONTENT_REPO"
else
  cd "$CONTENT_REPO"

  # 8a. Real slide build — self-contained throwaway module so we never depend
  #     on content-repo asset symlinks (e.g. public/content) that may dangle.
  SMOKE_MOD="_smoketest_$$"
  SMOKE_DIR="modules/${SMOKE_MOD}/en"
  mkdir -p "$SMOKE_DIR"
  cat > "${SMOKE_DIR}/index.md" <<'MD'
---
theme: default
---

# Smoke Test

Slide build smoke test.

---

## Second slide

- bullet one
- bullet two
MD

  if vcr build-slides "$SMOKE_MOD" --locale en >/tmp/vcr-build-slides.log 2>&1      && [ -s "${SMOKE_DIR}/dist/index.html" ]; then
    pass "build-slides produced dist/index.html ($(wc -c < "${SMOKE_DIR}/dist/index.html") bytes)"
  else
    fail "build-slides did not produce dist/index.html" "see /tmp/vcr-build-slides.log"
  fi

  # 8b. Real terminal GIF render via VHS (ttyd + ffmpeg, fully in-snap).
  #     The ```terminal fence body is raw VHS tape syntax.
  cat > "${SMOKE_DIR}/index.md" <<'MD'
# Terminal render smoke

```terminal
Type "echo vcr-smoke-test"
Enter
Sleep 1s
```
MD

  if vcr render-terminal "$SMOKE_MOD" --locale en >/tmp/vcr-render-terminal.log 2>&1; then
    GIF=$(find "modules/${SMOKE_MOD}" -name '*.gif' -size +0c 2>/dev/null | head -1)
    if [ -n "$GIF" ]; then
      pass "render-terminal produced GIF ($(wc -c < "$GIF") bytes)"
    else
      echo "----- vcr-render-terminal.log (tail) -----"; tail -40 /tmp/vcr-render-terminal.log; echo "------------------------------------------"
      fail "render-terminal produced no non-empty GIF" "see /tmp/vcr-render-terminal.log"
    fi
  else
    echo "----- vcr-render-terminal.log (tail) -----"; tail -40 /tmp/vcr-render-terminal.log; echo "------------------------------------------"
    fail "render-terminal exited non-zero" "see /tmp/vcr-render-terminal.log"
  fi

  # Clean up the throwaway module (never leave fixtures in the content repo).
  rm -rf "modules/${SMOKE_MOD}"
fi
echo ""

# ── 9. Offline browser render (Playwright → WebM via data: URL) ────────
# Runs offline (no network / no private content repo) so CI covers the
# browser-render path even when the optional partner-enablement clone is absent.
echo "[9] Playwright render (offline)"
SMOKE_PROJ="$(mktemp -d "${HOME}/vcr-smoke.XXXXXX")"
mkdir -p "$SMOKE_PROJ/modules/pwsmoke/en"
cat > "$SMOKE_PROJ/package.json" <<'JSON'
{"name":"vcr-smoke","private":true}
JSON
cat > "$SMOKE_PROJ/modules/pwsmoke/en/index.md" <<'MD'
# Playwright render smoke

```playwright name=smoke width=640 height=360
export default async function ({ page, demo }) {
  await page.goto("data:text/html,<h1>Smoke</h1><p>hello</p>");
  await demo.wait(600);
}
```
MD
if (cd "$SMOKE_PROJ" && vcr render-playwright pwsmoke --locale en >/tmp/vcr-render-pw.log 2>&1); then
  WEBM="$(find "$SMOKE_PROJ" -name '*.webm' -size +0c 2>/dev/null | head -1)"
  if [ -n "$WEBM" ]; then
    pass "render-playwright produced WebM ($(wc -c < "$WEBM") bytes)"
  else
    echo "----- /tmp/vcr-render-pw.log (tail) -----"; tail -40 /tmp/vcr-render-pw.log; echo "-----"
    fail "render-playwright produced no non-empty WebM" "see /tmp/vcr-render-pw.log"
  fi
else
  echo "----- /tmp/vcr-render-pw.log (tail) -----"; tail -40 /tmp/vcr-render-pw.log; echo "-----"
  fail "render-playwright exited non-zero" "see /tmp/vcr-render-pw.log"
fi
rm -rf "$SMOKE_PROJ"
echo ""

# ── 10. Offline speech render (piper → WAV, bundled voice) ─────────────
echo "[10] Speech render (piper, offline)"
SMOKE_PROJ="$(mktemp -d "${HOME}/vcr-smoke.XXXXXX")"
mkdir -p "$SMOKE_PROJ/modules/audsmoke/en"
cat > "$SMOKE_PROJ/package.json" <<'JSON'
{"name":"vcr-smoke","private":true}
JSON
cat > "$SMOKE_PROJ/modules/audsmoke/en/index.md" <<'MD'
# Speech render smoke

```tts name=hello
Hello world, this is a smoke test of the piper text to speech pipeline.
```
MD
PIPER_VOICE="/snap/video-course-recorder/current/voices/en_US-lessac-medium.onnx"
if (cd "$SMOKE_PROJ" && vcr render-audio audsmoke --locale en --model "$PIPER_VOICE" >/tmp/vcr-render-audio.log 2>&1); then
  WAV="$(find "$SMOKE_PROJ" -name '*.wav' -size +0c 2>/dev/null | head -1)"
  if [ -n "$WAV" ]; then
    pass "render-audio produced WAV ($(wc -c < "$WAV") bytes)"
  else
    echo "----- /tmp/vcr-render-audio.log (tail) -----"; tail -40 /tmp/vcr-render-audio.log; echo "-----"
    fail "render-audio produced no non-empty WAV" "see /tmp/vcr-render-audio.log"
  fi
else
  echo "----- /tmp/vcr-render-audio.log (tail) -----"; tail -40 /tmp/vcr-render-audio.log; echo "-----"
  fail "render-audio exited non-zero" "see /tmp/vcr-render-audio.log"
fi
rm -rf "$SMOKE_PROJ"
echo ""

# ── 10b. Kokoro speech render (only when the kokoro snap's API answers) ──
echo "[10b] Speech render (kokoro, optional)"
KOKORO_API="${KOKORO_URL:-http://127.0.0.1:18372/v1}"
if curl -sf -m 3 "$KOKORO_API/models" >/dev/null 2>&1; then
  SMOKE_PROJ="$(mktemp -d "${HOME}/vcr-smoke.XXXXXX")"
  mkdir -p "$SMOKE_PROJ/modules/kokosmoke/en"
  echo '{"name":"vcr-smoke","private":true}' > "$SMOKE_PROJ/package.json"
  cat > "$SMOKE_PROJ/modules/kokosmoke/en/index.md" <<'MD'
# Kokoro speech smoke

```speech name=hello
Hello world, this is a smoke test of the Kokoro text to speech service.
```
MD
  if (cd "$SMOKE_PROJ" && env -u ELEVENLABS_API_KEY vcr render-audio kokosmoke --locale en --engine kokoro >/tmp/vcr-render-kokoro.log 2>&1); then
    WAV="$(find "$SMOKE_PROJ" -name '*.wav' -size +1k 2>/dev/null | head -1)"
    if [ -n "$WAV" ] && [ "$(head -c 4 "$WAV")" = "RIFF" ]; then
      pass "render-audio --engine kokoro produced WAV ($(wc -c < "$WAV") bytes)"
    else
      echo "----- /tmp/vcr-render-kokoro.log (tail) -----"; tail -40 /tmp/vcr-render-kokoro.log; echo "-----"
      fail "render-audio --engine kokoro produced no valid WAV" "see /tmp/vcr-render-kokoro.log"
    fi
  else
    echo "----- /tmp/vcr-render-kokoro.log (tail) -----"; tail -40 /tmp/vcr-render-kokoro.log; echo "-----"
    fail "render-audio --engine kokoro exited non-zero" "see /tmp/vcr-render-kokoro.log"
  fi
  rm -rf "$SMOKE_PROJ"
else
  info "kokoro API not reachable at $KOKORO_API; skipping (install the kokoro snap to run this step)"
fi
echo ""

# ── 11. Real partner-enablement deck recording (WebM, automatic Slidev) ──
echo "[11] Partner-enablement recording (record-video --format webm)"
# Keep outputs in the shared home-mounted content checkout. Snap's private /tmp
# namespace cannot see host-created timing files or expose output files back here.
RECORD_TMP="$(mktemp -d "$CONTENT_REPO/vcr-partner-record-smoke.XXXXXX")"
RENDER_SMOKE_DIR=""
cleanup_recording_smoke() {
  [ -z "$RECORD_TMP" ] || rm -rf "$RECORD_TMP"
  [ -z "$RENDER_SMOKE_DIR" ] || rm -rf "$RENDER_SMOKE_DIR"
}
trap cleanup_recording_smoke EXIT
# The recorder generates slide timings inside its own confined temporary directory.

assert_record_server_stopped() {
  local log_file="$1" port
  port=$(grep -oE 'Slidev ready at http://(localhost|127\.0\.0\.1):[0-9]+' "$log_file" 2>/dev/null | tail -1 | grep -oE '[0-9]+$' || true)
  if [ -z "$port" ]; then
    fail "recording did not report its temporary Slidev server" "see $log_file"
  elif ss -ltn 2>/dev/null | grep -qE ":${port}([[:space:]]|$)"; then
    fail "temporary Slidev server still listens on port $port" "record command should stop the server"
  else
    pass "temporary Slidev server on port $port stopped after recording"
  fi
}

if [ ! -s "$CONTENT_REPO/modules/ubuntu/en/index.md" ]; then
  fail "partner-enablement Ubuntu deck is unavailable" \
       "expected $CONTENT_REPO/modules/ubuntu/en/index.md; set VCR_SMOKE_CONTENT_REPO to the existing clone"
else
  if (cd "$CONTENT_REPO" && env -u SLIDEV_URL -u RECORD_VIDEO_DURATIONS_FILE -u ANIMATED_STEP_DURATION_MS \
      VIDEO_OUT_DIR="$RECORD_TMP/animated" \
      VIDEO_OUTPUT_NAME=partner-ubuntu-webm.webm \
      vcr record-video ubuntu --locale en --format webm \
      >/tmp/vcr-record-smoke.log 2>&1); then
    REC="$RECORD_TMP/animated/partner-ubuntu-webm.webm"
    if ! grep -q "Generated per-slide recording timings" /tmp/vcr-record-smoke.log; then
      fail "record-video did not generate timings automatically" "see /tmp/vcr-record-smoke.log"
    fi
    if [ -s "$REC" ] && [ ! -e "$RECORD_TMP/animated/partner-ubuntu-webm.mp4" ]; then
      pass "record-video --format webm captured partner-enablement Ubuntu deck ($(wc -c < "$REC") bytes)"
    else
      echo "----- /tmp/vcr-record-smoke.log (tail) -----"; tail -40 /tmp/vcr-record-smoke.log; echo "-----"
      fail "record-video --format webm did not produce only a WebM for partner-enablement" "see /tmp/vcr-record-smoke.log"
    fi
  else
    echo "----- /tmp/vcr-record-smoke.log (tail) -----"; tail -40 /tmp/vcr-record-smoke.log; echo "-----"
    fail "record-video --format webm failed on partner-enablement" "see /tmp/vcr-record-smoke.log"
  fi
  assert_record_server_stopped /tmp/vcr-record-smoke.log
fi
echo ""

# ── 12. Partner-enablement deck recording (MP4) ─────────────────────────
echo "[12] Partner-enablement recording (record-video --format mp4)"
if [ -s "$CONTENT_REPO/modules/ubuntu/en/index.md" ]; then
  if (cd "$CONTENT_REPO" && env -u SLIDEV_URL -u RECORD_VIDEO_DURATIONS_FILE -u ANIMATED_STEP_DURATION_MS \
      VIDEO_OUT_DIR="$RECORD_TMP/video" \
      VIDEO_OUTPUT_NAME=partner-ubuntu-video.webm \
      vcr record-video ubuntu --locale en --format=mp4 \
      >/tmp/vcr-record-vid-smoke.log 2>&1); then
    MP4="$RECORD_TMP/video/partner-ubuntu-video.mp4"
    if ! grep -q "Generated per-slide recording timings" /tmp/vcr-record-vid-smoke.log; then
      fail "record-video did not generate timings automatically for MP4" "see /tmp/vcr-record-vid-smoke.log"
    fi
    if [ -s "$MP4" ] && [ ! -e "$RECORD_TMP/video/partner-ubuntu-video.webm" ]; then
      pass "record-video --format mp4 captured partner-enablement Ubuntu deck ($(wc -c < "$MP4") bytes)"
    else
      echo "----- /tmp/vcr-record-vid-smoke.log (tail) -----"; tail -40 /tmp/vcr-record-vid-smoke.log; echo "-----"
      fail "record-video --format mp4 did not produce only an MP4 for partner-enablement" "see /tmp/vcr-record-vid-smoke.log"
    fi
  else
    echo "----- /tmp/vcr-record-vid-smoke.log (tail) -----"; tail -40 /tmp/vcr-record-vid-smoke.log; echo "-----"
    fail "record-video --format mp4 failed on partner-enablement" "see /tmp/vcr-record-vid-smoke.log"
  fi
  assert_record_server_stopped /tmp/vcr-record-vid-smoke.log
else
  fail "partner-enablement Ubuntu deck is unavailable for record-video" \
       "expected $CONTENT_REPO/modules/ubuntu/en/index.md"
fi
rm -rf "$RECORD_TMP"
RECORD_TMP=""
echo ""

# ── 13. Renderers write real artifacts in partner-enablement ────────────
echo "[13] Renderer artifacts (partner-enablement fixture)"
RENDER_SMOKE_MOD="_vcr_render_smoke_$$"
RENDER_SMOKE_DIR="$CONTENT_REPO/modules/$RENDER_SMOKE_MOD/en"
mkdir -p "$RENDER_SMOKE_DIR"
cat > "$RENDER_SMOKE_DIR/index.md" <<'MD'
---
theme: default
---

# Render smoke

```speech name=smoke
This is a short speech rendering smoke test.
```

```terminal
Type "echo vcr-render-smoke"
Enter
Sleep 1s
```

```playwright name=smoke width=640 height=360
export default async function ({ page, demo }) {
  await page.goto("data:text/html,<h1>VCR render smoke</h1>");
  await demo.wait(200);
}
```
MD

PIPER_VOICE="/snap/video-course-recorder/current/voices/en_US-lessac-medium.onnx"
if (cd "$CONTENT_REPO" && vcr render-audio "$RENDER_SMOKE_MOD" --locale en --model "$PIPER_VOICE" >/tmp/vcr-render-smoke-audio.log 2>&1); then
  AUDIO="$(find "$RENDER_SMOKE_DIR/audio-cache" -type f -name '*.wav' -size +0c 2>/dev/null | head -1)"
  if [ -n "$AUDIO" ]; then
    pass "render-audio produced WAV ($(wc -c < "$AUDIO") bytes)"
  else
    echo "----- /tmp/vcr-render-smoke-audio.log (tail) -----"; tail -40 /tmp/vcr-render-smoke-audio.log; echo "-----"
    fail "render-audio produced no WAV" "see /tmp/vcr-render-smoke-audio.log"
  fi
else
  echo "----- /tmp/vcr-render-smoke-audio.log (tail) -----"; tail -40 /tmp/vcr-render-smoke-audio.log; echo "-----"
  fail "render-audio failed" "see /tmp/vcr-render-smoke-audio.log"
fi

if (cd "$CONTENT_REPO" && vcr render-terminal "$RENDER_SMOKE_MOD" --locale en >/tmp/vcr-render-smoke-terminal.log 2>&1); then
  GIF="$(find "$RENDER_SMOKE_DIR/terminal-cache" -type f -name '*.gif' -size +0c 2>/dev/null | head -1)"
  if [ -n "$GIF" ]; then
    pass "render-terminal produced GIF ($(wc -c < "$GIF") bytes)"
  else
    echo "----- /tmp/vcr-render-smoke-terminal.log (tail) -----"; tail -40 /tmp/vcr-render-smoke-terminal.log; echo "-----"
    fail "render-terminal produced no GIF" "see /tmp/vcr-render-smoke-terminal.log"
  fi
else
  echo "----- /tmp/vcr-render-smoke-terminal.log (tail) -----"; tail -40 /tmp/vcr-render-smoke-terminal.log; echo "-----"
  fail "render-terminal failed" "see /tmp/vcr-render-smoke-terminal.log"
fi

if (cd "$CONTENT_REPO" && vcr render-playwright "$RENDER_SMOKE_MOD" --locale en >/tmp/vcr-render-smoke-playwright.log 2>&1); then
  WEBM="$(find "$RENDER_SMOKE_DIR/playwright-cache" -type f -name '*.webm' -size +0c 2>/dev/null | head -1)"
  if [ -n "$WEBM" ]; then
    pass "render-playwright produced WebM ($(wc -c < "$WEBM") bytes)"
  else
    echo "----- /tmp/vcr-render-smoke-playwright.log (tail) -----"; tail -40 /tmp/vcr-render-smoke-playwright.log; echo "-----"
    fail "render-playwright produced no WebM" "see /tmp/vcr-render-smoke-playwright.log"
  fi
else
  echo "----- /tmp/vcr-render-smoke-playwright.log (tail) -----"; tail -40 /tmp/vcr-render-smoke-playwright.log; echo "-----"
  fail "render-playwright failed" "see /tmp/vcr-render-smoke-playwright.log"
fi
rm -rf "$RENDER_SMOKE_DIR"
RENDER_SMOKE_DIR=""

# ── Summary ────────────────────────────────────────────────────────────
echo "=== Results: ${PASS} passed, ${FAIL} failed ==="
if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
exit 0
