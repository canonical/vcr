import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const sourceScript = path.join(testDir, "render-playwright-videos.js");
const trainingActions = path.join(testDir, "training-actions.js");
const caFixture = path.join(testDir, "fixtures", "test-root-ca.pem");

async function makeFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vcr-playwright-cert-test-"));
  const snap = path.join(root, "snap");
  const common = path.join(root, "common");
  const scripts = path.join(snap, "scripts");
  const playwright = path.join(snap, "node_modules", "playwright");
  const bin = path.join(root, "bin");
  await fs.mkdir(scripts, { recursive: true });
  await fs.mkdir(playwright, { recursive: true });
  await fs.mkdir(bin, { recursive: true });
  await fs.copyFile(sourceScript, path.join(scripts, "render-playwright-videos.js"));
  await fs.copyFile(trainingActions, path.join(scripts, "training-actions.js"));
  await fs.writeFile(path.join(playwright, "package.json"), '{"name":"playwright","type":"module","exports":"./index.js"}\n');
  await fs.writeFile(path.join(playwright, "index.js"), `
    import fs from "node:fs/promises";
    import path from "node:path";
    export const chromium = {
      async launch(options) {
        const env = options.env ?? process.env;
        return {
          async newContext(contextOptions) {
            await fs.writeFile(process.env.VCR_PW_CAPTURE, JSON.stringify({ home: env.HOME, ...contextOptions }));
            return {
              async newPage() {
                return { evaluate: async () => {}, goto: async () => {}, close: async () => {} };
              },
              async close() {
                await fs.writeFile(path.join(contextOptions.recordVideo.dir, "fixture.webm"), "fixture video");
              },
            };
          },
          async close() {},
        };
      },
    };
  `);
  await fs.writeFile(path.join(scripts, "slides.md"), [
    "# Certificate test", "", "```playwright",
    'export default async ({ page }) => { await page.goto("https://landscape-qs.lab.internal/"); }',
    "```", "",
  ].join("\n"));
  await fs.writeFile(path.join(bin, "certutil"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$VCR_CERTUTIL_CAPTURE"\n`);
  await fs.chmod(path.join(bin, "certutil"), 0o755);
  return { root, snap, common, bin, script: path.join(scripts, "render-playwright-videos.js") };
}

function runRenderer(fixture, extraEnv = {}, extraArgs = []) {
  const capture = path.join(fixture.root, "playwright-capture.json");
  const certutilCapture = path.join(fixture.root, "certutil-capture.txt");
  const result = spawnSync(process.execPath, [fixture.script, "--file", path.join(fixture.snap, "scripts", "slides.md"), "--cache-dir", path.join(fixture.root, "cache"), ...extraArgs], {
    cwd: fixture.root,
    env: {
      ...process.env,
      SNAP: fixture.snap,
      SNAP_USER_COMMON: fixture.common,
      PATH: `${fixture.bin}${path.delimiter}${process.env.PATH}`,
      VCR_PW_CAPTURE: capture,
      VCR_CERTUTIL_CAPTURE: certutilCapture,
      ...extraEnv,
    },
    encoding: "utf8",
  });
  return { result, capture, certutilCapture };
}

test("CA option imports the certificate into temporary NSS databases and cleans up afterward", async () => {
  const fixture = await makeFixture();
  try {
    const { result, capture, certutilCapture } = runRenderer(fixture, {}, ["--ca-cert", caFixture]);
    assert.equal(result.status, 0, result.stderr);
    const browserOptions = JSON.parse(await fs.readFile(capture, "utf8"));
    assert.match(browserOptions.home, /vcr-playwright-trust-/);
    assert.equal(await fs.access(browserOptions.home).then(() => true, () => false), false, "temporary trust home removed after render");
    const calls = await fs.readFile(certutilCapture, "utf8");
    assert.equal((calls.match(/^-N /gm) ?? []).length, 2);
    assert.equal((calls.match(/^-A /gm) ?? []).length, 2);
    assert.equal((calls.match(/-t C,,/g) ?? []).length, 2);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test("CA path can also come from VCR_PLAYWRIGHT_CA_CERT", async () => {
  const fixture = await makeFixture();
  try {
    const { result, certutilCapture } = runRenderer(fixture, { VCR_PLAYWRIGHT_CA_CERT: caFixture });
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await fs.readFile(certutilCapture, "utf8")).match(/^-A /gm)?.length, 2);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
