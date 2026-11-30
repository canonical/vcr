#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// ---------------------------------------------------------------------------
// ElevenLabs config — loaded from ~/.chatterbox/.elevenlabs.env (or process.env)
// ---------------------------------------------------------------------------
function loadEnvFile(filePath) {
  try {
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {
    // env file optional
  }
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

loadEnvFile(path.join(projectRoot, ".env.elevenlabs"));
// Under strict confinement $HOME is remapped to $SNAP_USER_DATA; snapd still
// exposes the real user home via SNAP_REAL_HOME (unset under classic).
loadEnvFile(path.join(process.env.SNAP_REAL_HOME ?? process.env.HOME ?? "/root", "chatterbox", ".elevenlabs.env"));

const ELEVENLABS_API_KEY  = process.env.ELEVENLABS_API_KEY;
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID ?? "HEfF1IJ9HcifVBNWZdCQ";
const ELEVENLABS_MODEL    = process.env.ELEVENLABS_MODEL    ?? "eleven_multilingual_v2";
const ELEVENLABS_DICT_ID  = process.env.ELEVENLABS_DICT_ID  ?? "iV3GvcfblriLHpxKiZZg";
const ELEVENLABS_DICT_VER = process.env.ELEVENLABS_DICT_VER ?? "azFYmgQFr9GN2XQ4y5Lq";
const HAS_ELEVENLABS_KEY = Boolean(ELEVENLABS_API_KEY);

const DEFAULT_MARKDOWN = "slides.md";
const DEFAULT_CACHE_DIR = "audio-cache";
const START = "<!-- sli-speech:start";
const END = "<!-- sli-speech:end -->";

const args = parseArgs(process.argv.slice(2));
const markdownPath = path.resolve(projectRoot, args.file ?? DEFAULT_MARKDOWN);
const cacheDir = path.resolve(path.dirname(markdownPath), args.cacheDir ?? DEFAULT_CACHE_DIR);
const dryRun = Boolean(args.dryRun);
const skipRender = Boolean(args.skipRender);
const ttsBin = args.ttsBin ?? "piper";
const model = args.model ?? process.env.PIPER_MODEL;

// ---------------------------------------------------------------------------
// Kokoro — local OpenAI-compatible TTS service (the `kokoro` inference snap)
// ---------------------------------------------------------------------------
const ENGINES = ["auto", "kokoro", "piper", "elevenlabs"];
const KOKORO_DEFAULT_URL = "http://127.0.0.1:18372/v1";
// The snap declares a content plug (`kokoro-provider`, interface content, content "inference-provider"). Once connected to
// the kokoro snap's `provider` slot, snapd mounts the slot's directory under the plug target, as a sub-directory named
// after it: $SNAP_COMMON/providers/kokoro/provider/provider.env (written by the kokoro snap at every start). Its
// OPENAI_BASE_URL line follows the kokoro snap's http.host/http.port settings.
const KOKORO_PROVIDER_DIR = process.env.KOKORO_PROVIDER_DIR
  ?? (process.env.SNAP_COMMON ? path.join(process.env.SNAP_COMMON, "providers", "kokoro") : undefined);
const { url: KOKORO_URL_RAW, source: KOKORO_URL_SOURCE } = resolveKokoroUrl();
const KOKORO_URL = KOKORO_URL_RAW.replace(/\/+$/, "");
const KOKORO_MODEL = process.env.KOKORO_MODEL ?? "kokoro-82m";
// Default Kokoro voice per module locale (voice prefix selects the language, see `kokoro voices`).
const KOKORO_VOICE_BY_LOCALE = { en: "af_heart", es: "ef_dora", fr: "ff_siwis", it: "if_sara", pt: "pf_dora", hi: "hf_alpha" };
const kokoroVoice = args.voice ?? process.env.KOKORO_VOICE
  ?? KOKORO_VOICE_BY_LOCALE[String(args.locale ?? "en").slice(0, 2).toLowerCase()] ?? "af_heart";
const kokoroSpeed = parseSpeed(args.speed ?? process.env.KOKORO_SPEED ?? "1");

const requestedEngine = String(args.engine ?? process.env.VCR_TTS_ENGINE ?? "auto").toLowerCase();
if (!ENGINES.includes(requestedEngine)) {
  throw new Error(`Unknown TTS engine '${requestedEngine}'. Use one of: ${ENGINES.join(", ")}.`);
}
const engine = await pickEngine();

if (engine === "elevenlabs") {
  console.log(`Using ElevenLabs (voice=${ELEVENLABS_VOICE_ID}, model=${ELEVENLABS_MODEL})`);
} else if (engine === "kokoro") {
  console.log(`Using Kokoro (${KOKORO_URL} from ${KOKORO_URL_SOURCE}, model=${KOKORO_MODEL}, voice=${kokoroVoice}, speed=${kokoroSpeed})`);
} else if (requestedEngine === "auto" && !args.model && !process.env.PIPER_MODEL) {
  // auto reached Piper only because Kokoro did not answer
  console.log(`No ElevenLabs API key and no Kokoro service at ${KOKORO_URL} — falling back to piper (${ttsBin})`);
} else {
  console.log(`Using piper (${ttsBin})`);
}

const markdown = await fs.readFile(markdownPath, "utf8");
const processed = await renderSpeechBlocks(markdown);

if (processed.changed && !dryRun) {
  await fs.writeFile(markdownPath, processed.markdown);
}

console.log(
  `${dryRun ? "Would update" : "Updated"} ${path.relative(process.cwd(), markdownPath)}: ${processed.rendered} rendered, ${processed.reused} reused, ${processed.changed ? "markdown changed" : "markdown unchanged"}`
);
if (processed.rendered === 0 && processed.reused === 0) {
  console.log(`No speech blocks found in ${path.relative(process.cwd(), markdownPath)}; ${dryRun ? "no artifacts would be generated" : "no artifacts were generated"}`);
}

async function renderSpeechBlocks(input) {
  const withoutCached = stripCachedBlocks(input);
  const blockPattern = /(^|\n)(?:(```|~~~)([^\s`~]+)([^\n]*)\n([\s\S]*?)\n\2[ \t]*(?=\n|$)|<!--\n([\s\S]*?)\n-->)/g;
  let output = "";
  let lastIndex = 0;
  let rendered = 0;
  let reused = 0;
  let match;

  while ((match = blockPattern.exec(withoutCached)) !== null) {
    const [full, prefix, fence, language, meta = "", fencedText, commentText] = match;
    const blockStart = match.index + prefix.length;
    const source = withoutCached.slice(blockStart, match.index + full.length);
    output += withoutCached.slice(lastIndex, blockStart);

    const options = parseMeta(meta);
    const text = fencedText ?? commentText;
    if (!isSpeechSource({ language, options, commentText })) {
      output += source;
      lastIndex = match.index + full.length;
      continue;
    }

    const voiceModel = options.model ?? model;
    const blockVoice = options.voice ?? kokoroVoice;
    const blockSpeed = options.speed === undefined ? kokoroSpeed : parseSpeed(options.speed);
    const format = engine === "elevenlabs" ? "mp3" : "wav";
    const cacheKey = engine === "elevenlabs" ? `elevenlabs-${ELEVENLABS_VOICE_ID}`
      : engine === "kokoro" ? `kokoro-${KOKORO_MODEL}-${blockVoice}-${blockSpeed}`
      : (voiceModel ?? "default");
    const hash = hashText(text, cacheKey);
    const basename = `${options.name ? slug(options.name) + "-" : ""}${hash}.${format}`;
    const assetPath = path.join(cacheDir, basename);
    const mediaPath = relativeMarkdownAssetPath(markdownPath, assetPath);

    const assetExists = await exists(assetPath);
    if (!assetExists || options.force) {
      rendered += 1;
      if (!dryRun && !skipRender) {
        await fs.mkdir(cacheDir, { recursive: true });
        if (engine === "elevenlabs") {
          await renderWithElevenLabs(text, assetPath);
        } else if (engine === "kokoro") {
          await renderWithKokoro(text, assetPath, { voice: blockVoice, speed: blockSpeed });
        } else {
          await renderWithLocalModel(text, assetPath, { command: options.ttsBin ?? ttsBin, model: voiceModel });
        }
      } else if (!dryRun && skipRender) {
        await fs.mkdir(cacheDir, { recursive: true });
        await fs.writeFile(assetPath, `placeholder for ${hash}\n`);
      }
    } else {
      reused += 1;
    }

    output += buildCachedBlock({ source, hash, mediaPath, format });
    lastIndex = match.index + full.length;
  }

  output += withoutCached.slice(lastIndex);
  return { markdown: output, rendered, reused, changed: output !== input };
}

function stripCachedBlocks(input) {
  const cachedPattern = /<!-- sli-speech:start[\s\S]*?<!-- sli-speech:source\n([\s\S]*?)\n<!-- sli-speech:end -->/g;
  return input.replace(cachedPattern, (_block, encoded) => Buffer.from(encoded.trim(), "base64").toString("utf8"));
}

function buildCachedBlock({ source, hash, mediaPath, format = "wav" }) {
  const encoded = Buffer.from(source, "utf8").toString("base64");
  const audio = `<audio class="sli-speech-track" src="${mediaPath}" preload="auto"></audio>`;
  return `${START} hash=${hash} format=${format} -->\n${audio}\n<!-- sli-speech:source\n${encoded}\n${END}`;
}

function relativeMarkdownAssetPath(markdownFile, assetPath) {
  const relativePath = path.relative(path.dirname(markdownFile), assetPath).split(path.sep).join("/");
  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

async function renderWithElevenLabs(text, assetPath) {
  const payload = JSON.stringify({
    text: text.trim(),
    model_id: ELEVENLABS_MODEL,
    voice_settings: { stability: 0.55, similarity_boost: 0.80 },
    pronunciation_dictionary_locators: [
      { pronunciation_dictionary_id: ELEVENLABS_DICT_ID, version_id: ELEVENLABS_DICT_VER },
    ],
  });
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}`, {
    method: "POST",
    headers: { "xi-api-key": ELEVENLABS_API_KEY, "Content-Type": "application/json" },
    body: payload,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`ElevenLabs API error ${res.status}: ${body}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(assetPath, buf);
  console.log(`  ElevenLabs → ${path.basename(assetPath)} (${(buf.length / 1024).toFixed(0)}KB)`);
}

// URL precedence: --kokoro-url, KOKORO_URL, the kokoro-provider plug (provider.env), then the default port.
function resolveKokoroUrl() {
  if (args.kokoroUrl) return { url: args.kokoroUrl, source: "--kokoro-url" };
  if (process.env.KOKORO_URL) return { url: process.env.KOKORO_URL, source: "KOKORO_URL" };
  if (KOKORO_PROVIDER_DIR) {
    // snapd puts the slot's `provider` directory below the target; also accept the file directly in the target
    // (KOKORO_PROVIDER_DIR pointing straight at a directory holding provider.env).
    let file = path.join(KOKORO_PROVIDER_DIR, "provider", "provider.env");
    let env;
    for (const candidate of [file, path.join(KOKORO_PROVIDER_DIR, "provider.env")]) {
      try {
        env = parseEnvText(readFileSync(candidate, "utf8"));
        file = candidate;
        break;
      } catch {
        // not there: try the next one
      }
    }
    // env stays undefined when the plug is not connected (directory missing or empty): use the default
    if (env?.OPENAI_BASE_URL) {
      if (!/^https?:\/\//.test(env.OPENAI_BASE_URL)) {
        throw new Error(`Ignoring ${file}: OPENAI_BASE_URL '${env.OPENAI_BASE_URL}' is not an http(s) URL.`);
      }
      return { url: env.OPENAI_BASE_URL, source: `the kokoro-provider plug (${env.SNAP_INSTANCE_NAME ?? env.SNAP_NAME ?? "kokoro"} provider.env)` };
    }
  }
  return { url: KOKORO_DEFAULT_URL, source: "the default" };
}

function parseEnvText(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
  }
  return out;
}

async function pickEngine() {
  if (requestedEngine === "elevenlabs") {
    if (!HAS_ELEVENLABS_KEY) throw new Error("--engine elevenlabs needs ELEVENLABS_API_KEY (see .env.elevenlabs.example).");
    return "elevenlabs";
  }
  if (requestedEngine !== "auto") return requestedEngine;
  if (HAS_ELEVENLABS_KEY) return "elevenlabs";
  if (args.model || process.env.PIPER_MODEL) return "piper";
  return (await kokoroReachable()) ? "kokoro" : "piper";
}

async function kokoroReachable() {
  try {
    const res = await fetch(`${KOKORO_URL}/models`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

function parseSpeed(value) {
  const speed = Number(value);
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    throw new Error(`Invalid speed '${value}': Kokoro accepts 0.5 to 2.0.`);
  }
  return speed;
}

async function renderWithKokoro(text, assetPath, { voice, speed }) {
  let res;
  try {
    res = await fetch(`${KOKORO_URL}/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: KOKORO_MODEL, input: text.trim(), voice, speed, response_format: "wav" }),
      signal: AbortSignal.timeout(300_000),
    });
  } catch (err) {
    throw new Error(`Kokoro service not reachable at ${KOKORO_URL} (${err.cause?.code ?? err.message}). Is the kokoro snap installed and running? Try 'kokoro status'. The URL came from ${KOKORO_URL_SOURCE}; if the kokoro snap is installed, connect it with 'sudo snap connect video-course-recorder:kokoro-provider kokoro:provider', or use --kokoro-url / KOKORO_URL for another address.`);
  }
  if (!res.ok) {
    throw new Error(`Kokoro API error ${res.status}: ${await res.text()}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 44 || buf.toString("latin1", 0, 4) !== "RIFF") {
    throw new Error(`Kokoro returned ${buf.length} bytes that are not a WAV file.`);
  }
  await fs.writeFile(assetPath, buf);
  console.log(`  Kokoro (${voice}) → ${path.basename(assetPath)} (${(buf.length / 1024).toFixed(0)}KB)`);
}

async function renderWithLocalModel(text, assetPath, { command, model }) {
  if (!model) {
    throw new Error("Missing TTS model. Pass --model path/to/model.onnx, set PIPER_MODEL, or add model=... to the speech block. Or use Kokoro: install and start the kokoro snap ('kokoro status') and pass --engine kokoro.");
  }
  await run(command, ["--model", model, "--output_file", assetPath], { cwd: projectRoot, input: text.trim() + "\n" });
  if (!(await exists(assetPath))) {
    throw new Error(`${command} did not create ${assetPath}`);
  }
}

function run(command, argv, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd: options.cwd, stdio: ["pipe", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
    child.stdin.end(options.input);
  });
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--skip-render") out.skipRender = true;
    else if (arg.startsWith("--file=")) out.file = arg.slice(7);
    else if (arg === "--file") out.file = argv[++i];
    else if (arg.startsWith("--cache-dir=")) out.cacheDir = arg.slice(12);
    else if (arg === "--cache-dir") out.cacheDir = argv[++i];
    else if (arg.startsWith("--tts-bin=")) out.ttsBin = arg.slice(10);
    else if (arg === "--tts-bin") out.ttsBin = argv[++i];
    else if (arg.startsWith("--model=")) out.model = arg.slice(8);
    else if (arg === "--model") out.model = argv[++i];
    else if (arg.startsWith("--engine=")) out.engine = arg.slice(9);
    else if (arg === "--engine") out.engine = argv[++i];
    else if (arg.startsWith("--voice=")) out.voice = arg.slice(8);
    else if (arg === "--voice") out.voice = argv[++i];
    else if (arg.startsWith("--speed=")) out.speed = arg.slice(8);
    else if (arg === "--speed") out.speed = argv[++i];
    else if (arg.startsWith("--kokoro-url=")) out.kokoroUrl = arg.slice(13);
    else if (arg === "--kokoro-url") out.kokoroUrl = argv[++i];
    else if (arg.startsWith("--locale=")) out.locale = arg.slice(9);
    else if (arg === "--locale") out.locale = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function parseMeta(meta) {
  const options = {};
  for (const token of meta.trim().split(/\s+/).filter(Boolean)) {
    const [key, ...rest] = token.split("=");
    const rawValue = rest.join("=");
    if (!rawValue) {
      options[token] = true;
      continue;
    }
    options[key] = rawValue.replace(/^[ '\"]|[ '\"]$/g, "");
  }
  return options;
}

function isSpeechSource({ language, options, commentText }) {
  if (language) {
    return language === "speech" || language === "tts" || options.speech === true || options.tts === true;
  }
  return isNarrationComment(commentText);
}

function isNarrationComment(text) {
  const trimmed = text.trim();
  return trimmed.length > 0 && !/<[\w/!][\s\S]*>/.test(trimmed);
}

function hashText(text, modelName) {
  return createHash("sha256").update(blockHashVersion()).update(modelName).update(text).digest("hex").slice(0, 12);
}

function blockHashVersion() {
  return "sli-speech-v1";
}

function slug(input) {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}
