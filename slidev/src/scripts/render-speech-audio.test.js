import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(testDir, "render-speech-audio.js");

// Smallest valid WAV: 44-byte header, no samples.
const WAV = Buffer.concat([
  Buffer.from("RIFF"), Buffer.from([36, 0, 0, 0]), Buffer.from("WAVEfmt "),
  Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0xc0, 0x5d, 0, 0, 0x80, 0xbb, 0, 0, 2, 0, 16, 0]),
  Buffer.from("data"), Buffer.from([0, 0, 0, 0]),
]);

async function mockKokoro({ status = 200, body = WAV } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", c => { data += c; });
    req.on("end", () => {
      if (req.url === "/v1/models") { res.setHeader("Content-Type", "application/json"); return res.end('{"data":[{"id":"kokoro-82m"}]}'); }
      requests.push({ url: req.url, method: req.method, body: data ? JSON.parse(data) : null });
      res.statusCode = status;
      res.end(status === 200 ? body : '{"error":{"message":"unknown voice \'nope\'"}}');
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => new Promise(r => server.close(r)) };
}

async function fixture(markdown) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vcr-kokoro-test-"));
  const file = path.join(dir, "slides.md");
  await fs.writeFile(file, markdown);
  return { dir, file, cache: path.join(dir, "audio-cache") };
}

function render(fx, extra = [], env = {}) {
  // async spawn: the mock server runs in this process and must keep serving while the script runs
  return new Promise(resolve => {
    const clean = { ...process.env, ...env };
    for (const k of ["ELEVENLABS_API_KEY", "PIPER_MODEL", "KOKORO_URL", "KOKORO_VOICE", "KOKORO_SPEED", "VCR_TTS_ENGINE"]) {
      if (!(k in env)) delete clean[k];
    }
    const child = spawn(process.execPath, [script, "--file", fx.file, "--cache-dir", fx.cache, ...extra], { env: clean, cwd: fx.dir });
    let stdout = "", stderr = "";
    child.stdout.on("data", d => { stdout += d; });
    child.stderr.on("data", d => { stderr += d; });
    child.on("close", status => resolve({ status, stdout, stderr }));
  });
}

const SLIDES = "# T\n\n```speech name=one\nHello world.\n```\n\n---\n\n```speech name=two voice=bf_emma speed=1.25\nSecond slide.\n```\n";

test("kokoro engine renders WAV files through /audio/speech with per-block voice and speed", async () => {
  const k = await mockKokoro(); const fx = await fixture(SLIDES);
  try {
    const r = await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Using Kokoro/);
    assert.match(r.stdout, /2 rendered, 0 reused/);
    assert.equal(k.requests.length, 2);
    assert.deepEqual(k.requests[0].body, { model: "kokoro-82m", input: "Hello world.", voice: "af_heart", speed: 1, response_format: "wav" });
    assert.equal(k.requests[1].body.voice, "bf_emma");
    assert.equal(k.requests[1].body.speed, 1.25);
    assert.equal(k.requests[0].url, "/v1/audio/speech");
    const files = (await fs.readdir(fx.cache)).sort();
    assert.equal(files.length, 2);
    assert.ok(files.every(f => f.endsWith(".wav")));
    const md = await fs.readFile(fx.file, "utf8");
    assert.match(md, /sli-speech:start hash=[0-9a-f]{12} format=wav/);
    assert.match(md, /<audio class="sli-speech-track" src="\.\/audio-cache\/one-[0-9a-f]{12}\.wav"/);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("kokoro results are cached; a different voice changes the cache key", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=one\nHello world.\n```\n");
  try {
    let r = await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url]);
    assert.match(r.stdout, /1 rendered, 0 reused/);
    r = await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url]);
    assert.match(r.stdout, /0 rendered, 1 reused/);
    assert.equal(k.requests.length, 1);
    r = await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url, "--voice", "bm_george"]);
    assert.match(r.stdout, /1 rendered, 0 reused/);
    assert.equal(k.requests.at(-1).body.voice, "bm_george");
    assert.equal((await fs.readdir(fx.cache)).length, 2);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("locale picks the default Kokoro voice; KOKORO_VOICE and --voice override it", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech\nHola.\n```\n");
  try {
    await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url, "--locale", "es"]);
    assert.equal(k.requests.at(-1).body.voice, "ef_dora");
    await fs.rm(fx.cache, { recursive: true, force: true });
    await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url, "--locale", "es"], { KOKORO_VOICE: "em_alex" });
    assert.equal(k.requests.at(-1).body.voice, "em_alex");
    await fs.rm(fx.cache, { recursive: true, force: true });
    await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url, "--locale", "es", "--voice", "if_sara"], { KOKORO_VOICE: "em_alex" });
    assert.equal(k.requests.at(-1).body.voice, "if_sara");
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("auto picks Kokoro when its service answers and no other engine is configured", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  try {
    const r = await render(fx, [], { KOKORO_URL: k.url });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Using Kokoro/);
    assert.equal(k.requests.length, 1);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("auto keeps Piper when a Piper model is given, and ElevenLabs when a key is set", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  try {
    let r = await render(fx, ["--dry-run", "--model", "voice.onnx"], { KOKORO_URL: k.url });
    assert.match(r.stdout, /Using piper/);
    r = await render(fx, ["--dry-run"], { KOKORO_URL: k.url, ELEVENLABS_API_KEY: "fake" });
    assert.match(r.stdout, /Using ElevenLabs/);
    assert.equal(k.requests.length, 0);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("auto falls back to Piper with a helpful message when Kokoro is not running", async () => {
  const fx = await fixture("```speech name=a\nHi.\n```\n");
  try {
    const r = await render(fx, [], { KOKORO_URL: "http://127.0.0.1:9/v1" });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /no Kokoro service at http:\/\/127\.0\.0\.1:9\/v1/);
    assert.match(r.stderr, /Missing TTS model.*kokoro snap/s);
  } finally { await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("explicit --engine kokoro with the service down fails with an actionable error", async () => {
  const fx = await fixture("```speech name=a\nHi.\n```\n");
  try {
    const r = await render(fx, ["--engine", "kokoro", "--kokoro-url", "http://127.0.0.1:9/v1"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Kokoro service not reachable.*kokoro status/s);
  } finally { await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("kokoro API errors, non-WAV bodies, bad engine and bad speed are reported", async () => {
  const bad = await mockKokoro({ status: 400 }); const notWav = await mockKokoro({ body: Buffer.from("not audio at all, definitely not a wav file header") });
  const fx = await fixture("```speech name=a voice=nope\nHi.\n```\n");
  try {
    let r = await render(fx, ["--engine", "kokoro", "--kokoro-url", bad.url]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /Kokoro API error 400.*unknown voice/s);
    r = await render(fx, ["--engine", "kokoro", "--kokoro-url", notWav.url]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /not a WAV file/);
    r = await render(fx, ["--engine", "nope"]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /Unknown TTS engine 'nope'/);
    r = await render(fx, ["--engine", "kokoro", "--kokoro-url", bad.url, "--speed", "9"]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /Invalid speed/);
    assert.equal(await fs.readdir(fx.cache).catch(() => []).then(f => f.length), 0);
  } finally { await bad.close(); await notWav.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

test("dry run with Kokoro makes no synthesis request and writes nothing", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  try {
    const r = await render(fx, ["--engine", "kokoro", "--kokoro-url", k.url, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Would update.*1 rendered/);
    assert.equal(k.requests.length, 0);
    assert.equal(await fs.readFile(fx.file, "utf8"), "```speech name=a\nHi.\n```\n");
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); }
});

async function providerDir(envText) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vcr-provider-test-"));
  if (envText !== undefined) await fs.writeFile(path.join(dir, "provider.env"), envText);
  return dir;
}

test("URL comes from the kokoro-provider plug's provider.env when connected", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  const pd = await providerDir(`SNAP_NAME=kokoro\nSNAP_INSTANCE_NAME=kokoro\nOPENAI_BASE_URL=${k.url}\n`);
  try {
    const r = await render(fx, [], { KOKORO_PROVIDER_DIR: pd });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Using Kokoro .* from the kokoro-provider plug \(kokoro provider\.env\)/);
    assert.equal(k.requests.length, 1);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(pd, { recursive: true, force: true }); }
});

test("URL precedence: --kokoro-url, then KOKORO_URL, then the plug", async () => {
  const flag = await mockKokoro(); const env = await mockKokoro(); const plug = await mockKokoro();
  const fx = await fixture("```speech name=a\nHi.\n```\n");
  const pd = await providerDir(`OPENAI_BASE_URL=${plug.url}\n`);
  try {
    let r = await render(fx, ["--engine", "kokoro", "--kokoro-url", flag.url], { KOKORO_URL: env.url, KOKORO_PROVIDER_DIR: pd });
    assert.match(r.stdout, /from --kokoro-url/);
    assert.deepEqual([flag.requests.length, env.requests.length, plug.requests.length], [1, 0, 0]);
    await fs.rm(fx.cache, { recursive: true, force: true });
    r = await render(fx, ["--engine", "kokoro"], { KOKORO_URL: env.url, KOKORO_PROVIDER_DIR: pd });
    assert.match(r.stdout, /from KOKORO_URL/);
    assert.deepEqual([flag.requests.length, env.requests.length, plug.requests.length], [1, 1, 0]);
    await fs.rm(fx.cache, { recursive: true, force: true });
    r = await render(fx, ["--engine", "kokoro"], { KOKORO_PROVIDER_DIR: pd });
    assert.match(r.stdout, /from the kokoro-provider plug/);
    assert.deepEqual([flag.requests.length, env.requests.length, plug.requests.length], [1, 1, 1]);
  } finally {
    for (const m of [flag, env, plug]) await m.close();
    await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(pd, { recursive: true, force: true });
  }
});

test("auto uses the plug URL to detect Kokoro", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  const pd = await providerDir(`OPENAI_BASE_URL=${k.url}\n`);
  try {
    const r = await render(fx, [], { KOKORO_PROVIDER_DIR: pd });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Using Kokoro/);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(pd, { recursive: true, force: true }); }
});

test("provider.env in the sub-directory snapd creates is found when KOKORO_PROVIDER_DIR is the plug target", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  const target = await fs.mkdtemp(path.join(os.tmpdir(), "vcr-target-"));
  await fs.mkdir(path.join(target, "provider"));
  await fs.writeFile(path.join(target, "provider", "provider.env"), `OPENAI_BASE_URL=${k.url}\n`);
  try {
    const r = await render(fx, ["--engine", "kokoro"], { KOKORO_PROVIDER_DIR: target });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /from the kokoro-provider plug/);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(target, { recursive: true, force: true }); }
});

test("unconnected plug (missing or empty provider.env) falls back to the default URL", async () => {
  const fx = await fixture("```speech name=a\nHi.\n```\n");
  const empty = await providerDir(); const noKey = await providerDir("SNAP_NAME=kokoro\n# comment\n");
  try {
    for (const dir of [empty, noKey, path.join(os.tmpdir(), "vcr-no-such-provider-dir")]) {
      const r = await render(fx, ["--engine", "kokoro", "--dry-run"], { KOKORO_PROVIDER_DIR: dir });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /http:\/\/127\.0\.0\.1:18372\/v1 from the default/);
    }
  } finally { await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(empty, { recursive: true, force: true }); await fs.rm(noKey, { recursive: true, force: true }); }
});

test("provider.env follows the kokoro snap's port, trailing slash and quotes are handled, a non-http value is rejected", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  const quoted = await providerDir(`OPENAI_BASE_URL="${k.url}/"\n`); const bad = await providerDir("OPENAI_BASE_URL=file:///etc/passwd\n");
  try {
    let r = await render(fx, ["--engine", "kokoro"], { KOKORO_PROVIDER_DIR: quoted });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(k.requests[0].url, "/v1/audio/speech");
    r = await render(fx, ["--engine", "kokoro", "--dry-run"], { KOKORO_PROVIDER_DIR: bad });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not an http\(s\) URL/);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(quoted, { recursive: true, force: true }); await fs.rm(bad, { recursive: true, force: true }); }
});

test("SNAP_COMMON/providers/kokoro is the default provider location", async () => {
  const k = await mockKokoro(); const fx = await fixture("```speech name=a\nHi.\n```\n");
  const common = await fs.mkdtemp(path.join(os.tmpdir(), "vcr-snapcommon-"));
  // the layout snapd creates: the slot's `provider` directory below the plug target
  await fs.mkdir(path.join(common, "providers", "kokoro", "provider"), { recursive: true });
  await fs.writeFile(path.join(common, "providers", "kokoro", "provider", "provider.env"), `OPENAI_BASE_URL=${k.url}\n`);
  try {
    const r = await render(fx, ["--engine", "kokoro"], { SNAP_COMMON: common });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /from the kokoro-provider plug/);
  } finally { await k.close(); await fs.rm(fx.dir, { recursive: true, force: true }); await fs.rm(common, { recursive: true, force: true }); }
});
