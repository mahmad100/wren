// Wren AI voice engine. Runs in an offscreen document (a hidden extension page) because
// the Kokoro model needs WebGPU and audio playback, which the service worker doesn't have.
// It turns sentences into audio on this computer, plays them, and reads ahead a few sentences
// so playback doesn't stall.
import { KokoroTTS, env, ort, ESpeakNg, pinyin, phonemize } from './kokoro.bundle.js';
import { LANG_VOICES, createLangVoices, toWav } from './langs.js';

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const CACHE_LIMIT = 40;

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;

let ttsPromise = null;
let current = null;     // id of the sentence that should be playing
let player = null;      // the <audio> element for it
const clips = new Map(); // `${voice}|${text}` -> { promise, started, cancelled, url }
// The model makes one clip at a time. What the reader is waiting to hear goes to the front of
// the line, ahead of read-ahead work, so jumping somewhere doesn't wait behind sentences that
// were being prepared for where it used to be.
const waiting = [];
let generating = false;

function emit(id, ev) {
  chrome.runtime.sendMessage({ type: 'aiEvent', id, ev }).catch(() => {});
}

// If Chrome's graphics process crashes, the model never answers again, and gives no error. So watch
// the graphics device it uses: once that's lost, work fails at once, and the reader asks for a fresh
// engine (see 'error' in content.js). The time limit is a backstop for any other kind of hang.
const CLIP_TIMEOUT = 45000; // less than the reader's own 60 s wait
let deviceLost = null; // a promise that rejects when the device is lost
function watchDevice(device) {
  deviceLost = device.lost.then((info) => { throw new Error(`WebGPU device lost: ${info.message || info.reason}`); });
  deviceLost.catch(() => {}); // seen by whoever is waiting on it
}

function makeClip(work) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('WebGPU stopped responding')), CLIP_TIMEOUT);
  });
  return Promise.race([deviceLost, timeout, work].filter(Boolean)).finally(() => clearTimeout(timer));
}

// The voices for other languages. espeak-ng starts anew for each sentence, so its code is compiled once.
let espeakCode = null;
const langVoices = createLangVoices({
  ort, pinyin,
  espeak: (options) => ESpeakNg({
    ...options,
    instantiateWasm(imports, done) {
      espeakCode ??= WebAssembly.compileStreaming(fetch(new URL('./espeak-ng.wasm', import.meta.url)));
      espeakCode.then((code) => WebAssembly.instantiate(code, imports)).then(done);
      return {};
    },
  }),
  phonemizeEnglish: async (text) => (await phonemize(text, 'en-us')).join(' '),
  getKokoro: () => loadModel(current),
  onProgress: (message) => emit(current, { type: 'progress', message }),
});

async function makeLangClip(text, voice) {
  await langVoices.load(voice);
  // Korean runs on the graphics chip too, without the English model having been loaded.
  const device = !deviceLost && ort.env.webgpu?.device;
  if (device) watchDevice(await device);
  const clip = await makeClip(langVoices.generate(text, voice));
  return { blob: toWav(clip), duration: clip.samples.length / clip.rate };
}

async function makeEnglishClip(text, voice, id) {
  const tts = await loadModel(id);
  const audio = await makeClip(tts.generate(text, { voice }));
  return { blob: audio.toBlob(), duration: audio.audio.length / audio.sampling_rate };
}

function loadModel(id) {
  if (!ttsPromise) {
    ttsPromise = (async () => {
      // Just after Chrome's graphics process restarts, it can take a moment to be available again.
      let adapter = null;
      for (let i = 0; navigator.gpu && !adapter && i < 3; i++) {
        if (i) await new Promise((r) => setTimeout(r, 700));
        adapter = await navigator.gpu.requestAdapter().catch(() => null);
      }
      if (!adapter) throw new Error('AI voices need WebGPU, which this computer or browser does not support.');
      let lastPct = -1;
      const tts = await KokoroTTS.from_pretrained(MODEL_ID, {
        dtype: 'fp32',
        device: 'webgpu',
        progress_callback: (p) => {
          if (p.status !== 'progress' || !p.file?.endsWith('.onnx')) return;
          const pct = Math.floor(p.progress);
          if (pct === lastPct || (pct < 100 && pct - lastPct < 2)) return;
          lastPct = pct;
          // Also fires when reading from the local cache, so say "loading", not "downloading".
          emit(current ?? id, { type: 'progress', message: `Loading AI voice ${pct}%` });
        },
      });
      watchDevice(await env.backends.onnx.webgpu.device);
      emit(current ?? id, { type: 'progress', message: 'Warming up AI voice…' });
      await Promise.race([deviceLost, tts.generate('Ready.', { voice: 'af_heart' })]); // compiles the GPU shaders once
      return tts;
    })();
    ttsPromise.catch(() => { ttsPromise = null; });
  }
  return ttsPromise;
}

function cancel(entry) {
  entry.cancelled = true;
  const i = waiting.indexOf(entry);
  if (i >= 0) waiting.splice(i, 1);
  if (!entry.started) entry.reject(new Error('cancelled'));
}

function getClip(text, voice, id, urgent = false) {
  const key = `${voice}|${text}`;
  const hit = clips.get(key);
  if (hit && !hit.cancelled) {
    clips.delete(key); // re-insert to mark it recently used
    clips.set(key, hit);
    const i = waiting.indexOf(hit);
    if (urgent && i > 0) waiting.unshift(...waiting.splice(i, 1));
    return hit.promise;
  }
  const entry = { key, text, voice, id, started: false, cancelled: false, url: null };
  entry.promise = new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }));
  entry.promise.catch(() => { if (clips.get(key) === entry) clips.delete(key); });
  clips.set(key, entry);
  if (urgent) waiting.unshift(entry);
  else waiting.push(entry);
  while (clips.size > CACHE_LIMIT) {
    const [oldKey, old] = clips.entries().next().value;
    if (old.url) URL.revokeObjectURL(old.url);
    clips.delete(oldKey);
    cancel(old);
  }
  generateNext();
  return entry.promise;
}

async function generateNext() {
  if (generating) return;
  generating = true;
  while (waiting.length) {
    const entry = waiting.shift();
    entry.started = true;
    try {
      const { blob, duration } = await (LANG_VOICES[entry.voice] ? makeLangClip : makeEnglishClip)(entry.text, entry.voice, entry.id);
      entry.url = URL.createObjectURL(blob);
      entry.resolve({ url: entry.url, duration });
    } catch (err) {
      entry.reject(err);
    }
  }
  generating = false;
}

function stopAudio() {
  if (player) {
    player.onended = player.onerror = null;
    player.pause();
    player = null;
  }
}

async function speak({ id, text, voice, rate, upcoming = [] }) {
  stopAudio();
  current = id;
  // Drop read-ahead work that's no longer needed (e.g. the reader jumped elsewhere).
  const wanted = new Set([text, ...upcoming].map((t) => `${voice}|${t}`));
  for (const [key, entry] of clips) {
    if (wanted.has(key)) entry.guessOnly = false;
    else if (!entry.started && !entry.guessOnly) {
      clips.delete(key);
      cancel(entry);
    }
  }
  let clip;
  try {
    clip = await getClip(text, voice, id, true);
  } catch (err) {
    if (current === id && err.message !== 'cancelled') emit(id, { type: 'error', errorMessage: err.message });
    return;
  }
  for (const t of upcoming) getClip(t, voice, id).catch(() => {});
  if (current !== id) return;

  const audio = new Audio(clip.url);
  audio.preservesPitch = true;
  audio.playbackRate = rate;
  audio.onended = () => { if (current === id) emit(id, { type: 'end' }); };
  audio.onerror = () => { if (current === id) emit(id, { type: 'error', errorMessage: 'Audio playback failed' }); };
  player = audio;
  try {
    await audio.play();
  } catch (err) {
    if (current === id) emit(id, { type: 'error', errorMessage: err.message });
    return;
  }
  if (current === id) emit(id, { type: 'start', duration: clip.duration / rate });
}

// Make a clip for where reading is likely to start next (the word under the pointer, say), ahead of
// read-ahead, so a click there starts at once. Only the latest guess is kept waiting.
let guess = null;
function prepare({ text, voice }) {
  const key = `${voice}|${text}`;
  if (guess?.key === key) return;
  if (guess?.guessOnly && !guess.started && !guess.cancelled) {
    clips.delete(guess.key);
    cancel(guess);
  }
  const known = clips.get(key);
  const isNew = !known || known.cancelled;
  getClip(text, voice, current, true).catch(() => {});
  guess = clips.get(key);
  if (guess && isNew) guess.guessOnly = true; // not needed by anything else, so it can be dropped
}

// Pause holds the clip where it is, so resume carries on mid-word. If there's nothing playing to
// hold (the clip is still being made, or has finished), say so: the reader then stops and
// resumes from the word instead.
function pauseAudio(id) {
  if (player && current === id && !player.paused) {
    player.pause();
    emit(id, { type: 'pause' });
    return;
  }
  if (current === id) {
    current = null; // don't start the clip when it's ready
    stopAudio();
  }
  emit(id, { type: 'pauseFailed' });
}

function resumeAudio(id) {
  if (!player || current !== id) {
    emit(id, { type: 'resumeFailed' });
    return;
  }
  player.play().then(
    () => { if (current === id) emit(id, { type: 'resume' }); },
    () => { if (current === id) emit(id, { type: 'resumeFailed' }); },
  );
}

// Free the model's memory when the AI voice hasn't been used for a while.
const IDLE_MS = 10 * 60 * 1000;
let idleTimer = null;
function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => chrome.runtime.sendMessage({ type: 'aiIdle' }).catch(() => {}), IDLE_MS);
}
touch();

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return;
  touch();
  if (msg.type === 'speak') speak(msg);
  else if (msg.type === 'prepare') prepare(msg);
  else if (msg.type === 'pause') pauseAudio(msg.id);
  else if (msg.type === 'resume') resumeAudio(msg.id);
  else if (msg.type === 'stop') {
    current = null;
    stopAudio();
  }
});
