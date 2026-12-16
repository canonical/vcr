# VCR — Video Course Recorder

[![video-course-recorder](https://snapcraft.io/video-course-recorder/badge.svg)](https://snapcraft.io/video-course-recorder)

VCR turns training courses into code. Each slide, terminal demo, browser walkthrough,
and narration is expressed as source files. Courses are updated with a git patch —
no re-recording needed.

Built on [Slidev](https://sli.dev) and bundled as a single snap with:
- **[VHS](https://github.com/charmbracelet/vhs)** — terminal recordings in MP4 or GIF
- **[Playwright](https://playwright.dev/)** — browser session recordings
- **[FFmpeg](https://ffmpeg.org/)** — video conversion
- **[Piper](https://github.com/rhasspy/piper)** — local text-to-speech (bundled)
- **[Kokoro](https://github.com/canonical/kokoro-snap)** — optional higher-quality local text-to-speech, from the separate `kokoro` inference snap

## Quick Start

The first VCR release is available on the Snap Store's `latest/edge` channel. Other
channels may not have a release yet; check `snap info video-course-recorder` for
current availability. Install the edge release with:

```bash
sudo snap install video-course-recorder --edge
video-course-recorder --help
```

The snap declares the `vcr` command alias. If it is not available (for example,
a locally installed `--dangerous` build), create it with:

```bash
sudo snap alias video-course-recorder vcr
```

To use VCR, clone a content repository with a `modules/` directory and a
`package.json`, then run a module command from inside it:

```bash
git clone <content-repo-url>
cd <content-repo>
pnpm install          # install the content repo's Slidev/theme dependencies
vcr dev ubuntu        # start Slidev for modules/ubuntu/en/index.md
```


## CLI Usage

```
vcr <command> <module> [--locale <xx>] [options]
```

Commands that take a module are **module-aware**: they auto-detect a content repo
(has `modules/` + `package.json`) and resolve `<module> --locale en` →
`modules/<module>/en/index.md`.

### Render (pre-compute assets)

| Command | Description |
|---|---|
| `vcr render-audio <module>` | Pre-render speech audio (Kokoro, Piper or ElevenLabs → WAV/MP3) |
| `vcr render-terminal <module>` | Pre-render terminal recordings (VHS tape → MP4 by default) |
| `vcr render-playwright <module>` | Pre-render browser recordings (Playwright → WebM) |

Renderers scan the module entry and its recursively imported Markdown sources (`src:`
frontmatter). They only create artifacts for matching `txt speech`/`txt tts`, `txt terminal`/`txt tape`,
or `js playwright` blocks, respectively. Outputs go to `audio-cache/`, `terminal-cache/`,
and `playwright-cache/` inside the module. If a source contains no matching blocks, VCR
reports that no artifacts were generated rather than implying files were written.

### Build (produce artifacts)

| Command | Description |
|---|---|
| `vcr build-slides <module>` | Build a static Slidev SPA for hosting or live presenting |
| `vcr export-slides <module> [--format pdf|png|pptx|pptx-editable|md]` | Export slides to PDF, images, PowerPoint, or Markdown |
| `vcr build-scorm <module>` | Planned; currently exits with a not-implemented error |

Run `vcr export-slides ubuntu` to generate `modules/ubuntu/en/ubuntu-en.pdf`.
Use `--locale` to export another locale and `--output` to choose a filename.
Relative output paths are resolved from the module's locale directory, and VCR
adds the `.pdf` extension if omitted.

```bash
vcr export-slides ubuntu --output handouts/ubuntu
```

The snap bundles Chromium for PDF export. To test PDF export from a source
checkout, run `pnpm install` in the checkout's `slidev/src` directory.
Then run the CLI from your content repository.

```bash
VCR_CHECKOUT=/path/to/vcr
PATH="$VCR_CHECKOUT/slidev/src/node_modules/.bin:$PATH" \
  node "$VCR_CHECKOUT/bin/vcr.js" export-slides ubuntu
```

### Record

Recording commands start a temporary local Slidev dev server for the selected module,
wait until it is ready, record the deck, and stop the server automatically. No separate
`vcr dev` process is needed. Advanced users can set `SLIDEV_URL` to record from an
already-running server instead.

| Command | Description |
|---|---|
| `vcr generate-durations <module> [--fallback 1000] [--padding 500] [--dry-run]` | Generate per-slide timings from cached audio/video/terminal media |
| `vcr record-video <module> [--format webm|mp4] [--duration=1500ms] [--durations-file=<path>]` | Generate per-slide timings automatically unless overridden, then record the deck in WebM (default) or MP4 |

Use `vcr <command> --help` (or `vcr help <command>`) for command-specific flags,
defaults, output details, and examples. Although `build-scorm` appears in CLI
help, it is not implemented yet and currently exits with a not-implemented error.

`generate-durations` writes `durations.txt` next to the module's `index.md` by default.
Use `--output <path>` to choose another location. It uses the longest detected media
length on a slide plus the padding; slides without detected media use the fallback.

### Operations

| Command | Description |
|---|---|
| `vcr dev <module>` | Start Slidev dev server for live editing |
| `vcr validate <module>` | Validate course content for correctness |

### Meta

| Command | Description |
|---|---|
| `vcr help [<command>]` | Show the command list or detailed help |
| `vcr version` | Print the installed VCR version |

### Examples

```bash
# Generate per-slide timings from the deck, record WebM, and stop the server automatically
vcr record-video ubuntu

# Use a uniform step duration instead of generated per-slide timings
vcr record-video ubuntu --duration=1500ms

# Choose MP4 instead
vcr record-video ubuntu --format mp4 --duration=1500ms

# Optional: generate/preview per-slide timing metadata
vcr generate-durations ubuntu --dry-run
```

## Content Repo Structure

VCR CLI expects a content repository with this layout:

```
partner-enablement/
├── modules/
│   └── ubuntu/
│       ├── en/
│       │   └── index.md        ← Slidev entry point
│       └── es/
│           └── index.md
├── shared/                      ← brand assets, themes
├── package.json                 ← @slidev/cli + theme deps
└── courses/                     ← course manifests
```

Run `pnpm install` inside the content repo to install Slidev and theme dependencies
locally (Vite needs writable `node_modules` for its dep cache).

## Snap Details

VCR is packaged as a **strictly confined** snap on the `core24` (Ubuntu 24.04)
base. It declares the `home`, `network`, `network-bind`, `browser-support`,
`desktop`, `desktop-legacy`, and `opengl` interfaces for course files, local
Slidev servers, browser recording, and desktop integration. See
[snap/README.md](snap/README.md) for the packaging details.

### Bundled tools

| Tool | Source | Version |
|---|---|---|
| Node.js | Snapcraft npm plugin | 24.x |
| Slidev CLI | npm global install | 53.0.0 |
| Slidev themes | npm global install | 0.25.0 |
| FFmpeg / ffprobe | Ubuntu 24.04 `stage-packages` | Ubuntu archive version (not pinned by VCR) |
| VHS | Go build from source | v0.9.0 |
| Piper TTS | `piper-tts/edge` snap | edge (not pinned by VCR) |
| Playwright + Chromium | npm + browser install | 1.64.0 |

The source workspace uses its own lockfile (`slidev/src/pnpm-lock.yaml`), which
currently resolves Slidev CLI 52.16.0 and Playwright 1.61.0. The snap build pins
different versions explicitly; the table above describes the packaged snap.

## Feature Details

### Terminal recordings in slides

In the slide's `index.md`, put the VHS script in a `txt terminal` or `txt tape`
fence between the `sli-terminal:source` and `sli-terminal:end` comments.
The renderer adds the markers on the first render. When editing a rendered
slide, keep all three comments and edit only the fenced script.

````md
<!-- sli-terminal:start -->
<!-- sli-terminal:source -->
```txt terminal name=install-demo
Set Width 1200
Set Height 600
Type "echo hello from a cached terminal recording"
Enter
Sleep 1s
```
<!-- sli-terminal:end -->
````

Then run `vcr render-terminal <module>`. The renderer executes each tape block with
`vhs`, writes the generated recording under `terminal-cache/`, and replaces the source
fence with a cached block that Slidev renders directly. Re-running regenerates
only changed tapes.

Terminal recordings default to MP4. Add `format=gif` to a fence to request a GIF
for that block. From `slidev/src`, run `pnpm run terminal:render --format gif`
to default to GIF for that run. An explicit fence format takes precedence.

### Playwright browser recordings

In the slide's `index.md`, put the `js playwright` fence between the
`sli-playwright:source` and `sli-playwright:end` comments. The renderer adds
the markers on the first render and writes the video above the source
comment. Keep all three comments when editing the script.

````md
<!-- sli-playwright:start -->
<!-- sli-playwright:source -->
```js playwright name=demo width=1280 height=720
export default async function ({ page }) {
  await page.goto("https://example.com", {
    waitUntil: "domcontentloaded",
  });
  await page.getByRole("heading", { name: "Example Domain" }).waitFor();
  await page.waitForTimeout(1000);
}
```
<!-- sli-playwright:end -->
````

Then run `vcr render-playwright <module>`. The renderer records the browser context
as WebM and caches videos under `playwright-cache/`.

For HTTPS sites using a private CA or a self-signed server certificate, pass the
PEM certificate explicitly. VCR imports it into a temporary Chromium NSS trust
database for that render only; the database is removed afterward. Under strict
Snap confinement, keep the certificate in a location accessible through the
`home` plug (for example, `~/certs/`). Root CA certificates are trusted as CAs;
non-CA certificates are trusted as individual peers.

```bash
vcr render-playwright landscape-enterprise-07 --ca-cert ~/certs/landscape-lab-ca.pem
# Equivalent environment setting:
VCR_PLAYWRIGHT_CA_CERT=~/certs/landscape-lab-ca.pem vcr render-playwright landscape-enterprise-07
```

Each session also receives a `demo` helper for guided, learner-friendly
interaction: a visible pointer that travels to a target, a temporary highlight,
readable typing, and instructional pauses.

````md
<!-- sli-playwright:start -->
<!-- sli-playwright:source -->
```js playwright name=guided width=1280 height=720
export default async function ({ page, demo }) {
  await page.goto("https://example.com");
  await demo.highlight(page.getByRole("heading", { name: "Example Domain" }), 1200);
  await demo.click(page.getByRole("link", { name: "More information" }));
  await demo.type(page.getByRole("searchbox"), "microcloud");
  await demo.wait(800);
}
```
<!-- sli-playwright:end -->
````

The helper is a thin layer over native Playwright locators and never replaces
navigation, locators, or assertions. See [docs/playwright-actions.md](docs/playwright-actions.md)
for the full action list and configuration, and
[slidev/src/playwright-actions-example.md](slidev/src/playwright-actions-example.md)
for a renderable, product-neutral example.

### Speech audio in slides

Add the narration to a `txt speech` block in the slide’s `index.md`.

````md
```txt speech name=intro
Welcome to the MicroCloud lesson. This narration is generated locally and cached.
```
````

Then run `vcr render-audio <module>`. WAV files are written under `audio-cache/`
with autoplaying `<audio>` elements.

Three engines are supported (`--engine auto|kokoro|piper|elevenlabs`, or `VCR_TTS_ENGINE`):

| Engine | When `auto` picks it | Needs |
|---|---|---|
| ElevenLabs | an `ELEVENLABS_API_KEY` is configured | network, API key |
| Piper | `--model voice.onnx` or `PIPER_MODEL` is given | bundled in this snap |
| Kokoro | otherwise, if the Kokoro API answers | the `kokoro` inference snap running on the same machine |

**Kokoro** is a separate snap that serves an OpenAI-compatible API on `http://127.0.0.1:18372/v1`
(`kokoro status` shows whether it runs). VCR calls `POST /audio/speech` over the `network` interface.
Pick the voice with `--voice af_heart` (list them with `kokoro voices`) and the speed with `--speed 1.1`.

The address is found in this order: `--kokoro-url`, `KOKORO_URL`, the `kokoro-provider` plug, then
`http://127.0.0.1:18372/v1`. The plug is a `content` interface (`inference-provider`) that VCR declares and the
kokoro snap offers as its `provider` slot. Connect it once, and VCR reads `OPENAI_BASE_URL` from the `provider.env`
file the kokoro snap rewrites at every start, so a changed `kokoro set http.port=...` is followed automatically:

```bash
sudo snap connect video-course-recorder:kokoro-provider kokoro:provider
```

Without the connection VCR uses the default address, so nothing breaks if kokoro is not installed. Without `--voice` the voice follows the
module locale (`en` af_heart, `es` ef_dora, `fr` ff_siwis, `it` if_sara, `pt` pf_dora, `hi` hf_alpha). A single
block can override both: `txt speech name=intro voice=bf_emma speed=1.1`. Voice and speed are part of the cache
key, so changing them re-renders only the affected blocks.

```bash
vcr render-audio ubuntu --engine kokoro
vcr render-audio ubuntu --locale es --engine kokoro --speed 1.1
```

## Build and Test from Source

The module-aware `vcr` CLI is assembled into the snap by `snap/snapcraft.yaml`;
there are no root-level `pnpm run dev` or `pnpm run record-video` scripts. To
work on the Slidev-side scripts and run their unit tests:

```bash
cd slidev/src
pnpm install --frozen-lockfile
node --test scripts/*.test.js
```

To build and exercise the full CLI, install Snapcraft and have an initialized
LXD available, then build and install a local snap:

```bash
snapcraft pack --use-lxd
sudo snap install ./video-course-recorder_*.snap --dangerous
```

Run the end-to-end smoke suite against the installed snap from the repository
root. It creates the `vcr` alias if needed and uses an existing
`~/workspace/partner-enablement` checkout when present; otherwise set
`VCR_SMOKE_CONTENT_REPO` to a content repo path.

```bash
./snap/test-smoke.sh
# Example with a checkout elsewhere:
VCR_SMOKE_CONTENT_REPO=/path/to/partner-enablement ./snap/test-smoke.sh
```

GitHub Actions runs the snap build and smoke suite for pushes to `main` and pull
requests. The `Test` workflow runs the Spread verification suite on pull requests.
The Build workflow publishes trusted same-repository PR builds to a unique
`latest/edge/<branch>-pr<number>` channel (fork PRs build but are not published).
Each main build is released to `latest/edge`; after the main-branch smoke suite
passes, that same Store build set is promoted to `latest/beta`. Run the manually
dispatched Promote workflow to move beta to candidate, then candidate to stable;
it checks that the source channel is populated before promotion and verifies the
target afterward. Stable promotion also creates a GitHub Release with the
matching tagged Snap. The separate `Version Bump` workflow creates the next
semver tag required for a stable release.
