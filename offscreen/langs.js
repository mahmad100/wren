// AI voices for languages other than English (see LANG_VOICES). Three kinds:
//   kokoro  the model the English voices use, given phonemes made here (Spanish, Chinese)
//   kitten  Kitten TTS 2 Mini (Korean)
//   piper   one small model per voice (Persian, Chinese)
// The libraries are passed in, so this can also be tried outside Chrome (wren-build/test/langs.mjs).

const HF = 'https://huggingface.co';
const KITTEN = `${HF}/KittenML/kitten-tts-2-mini/resolve/main`;
const PIPER = `${HF}/rhasspy/piper-voices/resolve/main`;

// The ids are the ones in AI_VOICES (background.js).
export const LANG_VOICES = {
  ef_dora: { kind: 'kokoro', lang: 'es' },
  em_alex: { kind: 'kokoro', lang: 'es' },
  zf_xiaobei: { kind: 'kokoro', lang: 'zh' },
  zm_yunxi: { kind: 'kokoro', lang: 'zh' },
  zm_yunjian: { kind: 'kokoro', lang: 'zh' },
  zh_chaowen: { kind: 'piper', lang: 'zh', file: 'zh/zh_CN/chaowen/medium/zh_CN-chaowen-medium.onnx' },
  ko_seoyeon: { kind: 'kitten', lang: 'ko', key: 'seoyeon' },
  ko_minjun: { kind: 'kitten', lang: 'ko', key: 'minjun' },
  ko_jihoon: { kind: 'kitten', lang: 'ko', key: 'jihoon' },
  fa_amir: { kind: 'piper', lang: 'fa', file: 'fa/fa_IR/amir/medium/fa_IR-amir-medium.onnx' },
  fa_ganji: { kind: 'piper', lang: 'fa', file: 'fa/fa_IR/ganji/medium/fa_IR-ganji-medium.onnx' },
  fa_reza: { kind: 'piper', lang: 'fa', file: 'fa/fa_IR/reza_ibrahim/medium/fa_IR-reza_ibrahim-medium.onnx' },
};

// ---------- Text to phonemes ----------

// Punctuation is kept for its pauses. A dot, comma or colon inside a number stays with the number.
const PUNCT = /([.,:](?!\d)|(?<!\d)[.,:]|[;!?…—]+|["“”()]+)/;
const TO_ASCII = { '،': ',', '؛': ';', '؟': '?', '«': '“', '»': '”', '、': ',', '，': ',', '。': '.', '．': '.',
  '！': '!', '？': '?', '：': ':', '；': ';', '（': '(', '）': ')', '《': '“', '》': '”', '「': '“', '」': '”',
  '『': '“', '』': '”', '【': '“', '】': '”', '¿': '', '¡': '', '[': '(', ']': ')', '–': '—' };
const plainPunctuation = (t) => t.replace(/[،؛؟«»、，。．！？：；（）《》「」『』【】¿¡[\]–]/g, (c) => TO_ASCII[c]);

// [{ text }, { mark }, ...]: the stretches to say, and the punctuation between them.
function pieces(text) {
  return plainPunctuation(text).split(PUNCT).map((s, i) => (i % 2 ? { mark: s } : { text: s.replace(/\s+/g, ' ').trim() }))
    .filter((p) => p.mark || /[\p{L}\p{N}]/u.test(p.text));
}

// Hanzi for a number, so it's read as a Chinese speaker would say it (years digit by digit).
const DIGITS = '零一二三四五六七八九';
function hanziInt(s) {
  s = s.replace(/^0+(?=\d)/, '');
  if (s.length > 16) return [...s].map((d) => DIGITS[d]).join('');
  const four = (g) => {
    let out = '';
    let gap = false;
    [...g].forEach((d, i) => {
      if (d === '0') { gap = !!out; return; }
      out += (gap ? '零' : '') + DIGITS[d] + ['', '十', '百', '千'][g.length - 1 - i];
      gap = false;
    });
    return out;
  };
  const groups = [];
  for (let end = s.length; end > 0; end -= 4) groups.unshift(s.slice(Math.max(0, end - 4), end));
  let out = '';
  let gap = false;
  groups.forEach((g, i) => {
    if (!+g) { gap = !!out; return; }
    if (out && (gap || g[0] === '0')) out += '零';
    out += four(g.replace(/^0+/, '')) + ['', '万', '亿', '万亿'][groups.length - 1 - i];
    gap = false;
  });
  return (out || '零').replace(/^一十/, '十');
}
export function chineseNumbers(text) {
  const say = (n) => {
    const [int, dec] = n.split('.');
    return hanziInt(int) + (dec ? `点${[...dec].map((d) => DIGITS[d]).join('')}` : '');
  };
  return text.replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/(\d{4})(?=\s*年)/g, (y) => [...y].map((d) => DIGITS[d]).join(''))
    .replace(/(\d+(?:\.\d+)?)\s*[%％]/g, (_, n) => `百分之${say(n)}`)
    .replace(/\d+(?:\.\d+)?/g, say);
}

// Pinyin to the symbols Kokoro was trained on (from misaki's transcription.py, after pinyin-to-ipa, MIT).
// "0" marks where the tone goes.
const INITIALS = { zh: 'ꭧ', ch: 'ꭧʰ', sh: 'ʂ', b: 'p', c: 'ʦʰ', d: 't', f: 'f', g: 'k', h: 'x', j: 'ʨ', k: 'kʰ', l: 'l',
  m: 'm', n: 'n', p: 'pʰ', q: 'ʨʰ', r: 'ɻ', s: 's', t: 'tʰ', x: 'ɕ', z: 'ʦ' };
const FINALS = { a: 'a0', ai: 'ai0', an: 'a0n', ang: 'a0ŋ', ao: 'au0', e: 'ɤ0', ei: 'ei0', en: 'ə0n', eng: 'ə0ŋ', i: 'i0',
  ia: 'ja0', ian: 'jɛ0n', iang: 'ja0ŋ', iao: 'jau0', ie: 'je0', in: 'i0n', iu: 'jou0', ing: 'i0ŋ', iong: 'jʊ0ŋ',
  ong: 'ʊ0ŋ', ou: 'ou0', u: 'u0', ui: 'wei0', ua: 'wa0', uai: 'wai0', uan: 'wa0n', un: 'wə0n', uang: 'wa0ŋ',
  ueng: 'wə0ŋ', uo: 'wo0', o: 'wo0', v: 'y0', ve: 'ɥe0', van: 'ɥɛ0n', vn: 'y0n' };
const WHOLE = { er: 'ɚ0', o: 'ɔ0', m: 'm0', n: 'n0', ng: 'ŋ0', hm: 'hm0', hng: 'hŋ0', ê: 'ɛ0' };
// Syllables spelled with y- and w- are finals with no initial.
const NO_INITIAL = { yi: 'i', ya: 'ia', ye: 'ie', yao: 'iao', you: 'iu', yan: 'ian', yin: 'in', yang: 'iang', ying: 'ing',
  yong: 'iong', yu: 'v', yue: 've', yuan: 'van', yun: 'vn', wu: 'u', wa: 'ua', wo: 'uo', wai: 'uai', wei: 'ui',
  wan: 'uan', wen: 'un', wang: 'uang', weng: 'ueng' };
const TONES = { 1: '→', 2: '↗', 3: '↓', 4: '↘', 5: '' };
export function pinyinToIpa(syllable) {
  const m = /^([a-zêv]+)([0-5])$/.exec(syllable);
  if (!m) return '';
  const [, base] = m;
  const tone = TONES[m[2]] ?? '';
  if (WHOLE[base]) return WHOLE[base].replace('0', tone);
  let ini = '';
  let fin = NO_INITIAL[base];
  if (!fin) {
    ini = /^(?:zh|ch|sh|[bcdfghjklmnpqrstxz])/.exec(base)?.[0] || '';
    fin = base.slice(ini.length);
    if (/[jqx]/.test(ini)) fin = fin.replace(/^u/, 'v');
  }
  let ipa = FINALS[fin];
  if (fin === 'i' && /^(?:zh|ch|sh|r|z|c|s)$/.test(ini)) ipa = 'ɨ0';
  return ipa ? (INITIALS[ini] || '') + ipa.replace('0', tone) : '';
}

// ---------- Voices ----------

const CACHE = 'wren-voices';

export function createLangVoices({ ort, espeak, pinyin, phonemizeEnglish, getKokoro, onProgress = () => {}, providers = {} }) {
  // espeak-ng runs like its command line: each stretch is its own paragraph, and gives a line per clause.
  async function runEspeak(lang, texts) {
    const m = await espeak({
      print() {}, printErr() {},
      preRun: [(mod) => mod.FS.writeFile('in.txt', texts.join('\n\n'))],
      arguments: ['--phonout', 'out.txt', '-q', '-b', '1', '--ipa=3', '-v', lang, '-f', 'in.txt'],
    });
    return m.FS.readFile('out.txt', { encoding: 'utf8' }).split('\n').map((l) => l.trim()).filter(Boolean);
  }

  // Phonemes with the punctuation put back. "(en)" flags around foreign words are dropped, and
  // joined sounds (a diphthong, "ch") are marked with ^.
  async function espeakPhonemes(text, lang) {
    const parts = pieces(text);
    const said = parts.filter((p) => p.text);
    if (!said.length) return '';
    let lines = await runEspeak(lang, said.map((p) => p.text));
    if (lines.length !== said.length) {
      // A stretch became more than one clause, so match them up one at a time.
      lines = [];
      for (const p of said) lines.push((await runEspeak(lang, [p.text])).join(' '));
    }
    const clean = lines.map((l) => l.replace(/\([^)]*\)/g, '').replace(/\u200d/g, '^').replace(/\s+/g, ' ').trim());
    let out = '';
    for (const p of parts) {
      if (p.text) out += (out && !/[(“]$/.test(out) ? ' ' : '') + clean.shift();
      else if (/^[(“]/.test(p.mark)) out += ` ${p.mark}`;
      else out += p.mark;
    }
    return out.trim();
  }

  const JOINED = [['a^ɪ', 'I'], ['a^ʊ', 'W'], ['d^z', 'ʣ'], ['d^ʒ', 'ʤ'], ['e^ɪ', 'A'], ['o^ʊ', 'O'], ['ə^ʊ', 'Q'], ['s^s', 'S'],
    ['t^s', 'ʦ'], ['t^ʃ', 'ʧ'], ['ɔ^ɪ', 'Y']];
  const misaki = (ps) => JOINED.reduce((s, [a, b]) => s.replaceAll(a, b), ps).replace(/[\^-]/g, '');

  const syllables = (text) => pinyin(text, { toneType: 'num', type: 'array', v: true, nonZh: 'consecutive' })
    .map((s) => s.trim()).filter(Boolean);

  async function kokoroChinese(text) {
    let out = '';
    for (const p of pieces(chineseNumbers(text))) {
      if (p.mark) { out += `${p.mark} `; continue; }
      // Words apart, as in training; English words are said by the English front end.
      for (const word of new Intl.Segmenter('zh', { granularity: 'word' }).segment(p.text)) {
        if (/\p{Script=Han}/u.test(word.segment)) out += `${syllables(word.segment).map(pinyinToIpa).join('')} `;
        else if (/\p{L}/u.test(word.segment)) out += `${await phonemizeEnglish(word.segment)} `;
      }
    }
    return out.replace(/\s+([,.!?;:…—)”])/g, '$1').replace(/\s+/g, ' ').trim();
  }

  // Downloads are kept, so each voice is fetched once.
  async function getFile(url, label) {
    const cache = globalThis.caches ? await caches.open(CACHE).catch(() => null) : null;
    const hit = await cache?.match(url);
    if (hit) return hit.arrayBuffer();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Voice download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0;
    const chunks = [];
    let got = 0;
    let shown = -1;
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      const pct = total ? Math.min(100, Math.floor((got / total) * 100)) : 0;
      if (label && total && pct >= shown + 2) onProgress(`${label} ${shown = pct}%`);
    }
    const blob = new Blob(chunks);
    await cache?.put(url, new Response(blob)).catch(() => {});
    return blob.arrayBuffer();
  }
  const getJson = async (url) => JSON.parse(new TextDecoder().decode(await getFile(url)));

  // Loaded once each; a failed load is forgotten, so it can be tried again.
  const loaded = new Map();
  function once(key, load) {
    if (!loaded.has(key)) loaded.set(key, load().catch((err) => { loaded.delete(key); throw err; }));
    return loaded.get(key);
  }
  const session = (url, executionProviders) => once(url, async () =>
    ort.InferenceSession.create(new Uint8Array(await getFile(url, 'Loading voice')), { executionProviders }));

  // The voice files of a .npz (a zip that isn't compressed, or is deflated), as Float32Arrays.
  async function readNpz(buf) {
    const view = new DataView(buf);
    const out = {};
    let end = buf.byteLength - 22;
    while (view.getUint32(end, true) !== 0x06054b50) end--;
    let at = view.getUint32(end + 16, true);
    for (let n = view.getUint16(end + 10, true); n > 0; n--) {
      const method = view.getUint16(at + 10, true);
      const size = view.getUint32(at + 20, true);
      const nameLen = view.getUint16(at + 28, true);
      const name = new TextDecoder().decode(new Uint8Array(buf, at + 46, nameLen));
      const local = view.getUint32(at + 42, true);
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      let data = buf.slice(start, start + size);
      if (method === 8) data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      const head = new DataView(data);
      const offset = head.getUint8(6) === 1 ? 10 + head.getUint16(8, true) : 12 + head.getUint32(8, true);
      const descr = new TextDecoder().decode(new Uint8Array(data, 0, offset));
      out[name.replace(/\.npy$/, '')] = /<f2/.test(descr) ? halfFloats(new Uint16Array(data.slice(offset))) : new Float32Array(data.slice(offset));
      at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return out;
  }
  function halfFloats(src) {
    return Float32Array.from(src, (h) => {
      const e = (h >> 10) & 31;
      const f = h & 1023;
      const v = e ? 2 ** (e - 15) * (1 + f / 1024) : 2 ** -14 * (f / 1024);
      return h & 0x8000 ? -v : v;
    });
  }

  const ids = (list) => new ort.Tensor('int64', BigInt64Array.from(list, BigInt), [1, list.length]);

  async function kokoro(v, voice, text) {
    const tts = await getKokoro();
    const ps = v.lang === 'zh' ? await kokoroChinese(text) : misaki(await espeakPhonemes(text, v.lang));
    const { input_ids: input } = tts.tokenizer(ps, { truncation: true });
    const audio = await tts.generate_from_ids(input, { voice });
    return { samples: audio.audio, rate: audio.sampling_rate, phonemes: ps };
  }

  async function kitten(v, text) {
    const [model, vocab, packs] = await Promise.all([
      session(`${KITTEN}/kitten_tts_2_mini.onnx`, providers.kitten || ['webgpu', 'wasm']),
      once('kitten-vocab', () => getJson(`${KITTEN}/vocab.json`)),
      once(`kitten-${v.lang}`, async () => readNpz(await getFile(`${KITTEN}/voices_${v.lang}.npz`))),
    ]);
    const ps = misaki(await espeakPhonemes(text, v.lang)).replace(/g/g, 'ɡ');
    const tokens = [0, ...[...ps].map((c) => vocab[c]).filter((t) => t != null), 10, 0].slice(0, 512);
    const row = Math.min(tokens.length - 1, packs[v.key].length / 256 - 1) * 256;
    const out = await model.run({
      input_ids: ids(tokens),
      style: new ort.Tensor('float32', packs[v.key].slice(row, row + 256), [1, 256]),
      speed: new ort.Tensor('float32', Float32Array.of(1), [1]),
    });
    const [wav, dur] = model.outputNames.map((n) => out[n]);
    // The end mark's own sound is cut off.
    const frames = Array.from(dur.data, Number);
    const perFrame = Math.max(1, Math.round(wav.data.length / frames.reduce((a, b) => a + b, 0)));
    const tail = Math.max(0, frames.at(-1) - 1) * perFrame;
    return { samples: wav.data.slice(0, Math.max(perFrame, wav.data.length - tail)), rate: 24000, phonemes: ps };
  }

  async function piper(v, text) {
    const url = `${PIPER}/${v.file}`;
    const [config, model] = await Promise.all([
      once(`${url}.json`, () => getJson(`${url}.json`)),
      session(url, providers.piper || ['wasm']),
    ]);
    const map = config.phoneme_id_map;
    const seq = [...map['^']];
    let ps;
    if (config.phoneme_type === 'pinyin') {
      ps = [];
      for (const p of pieces(chineseNumbers(text).replace(/["“”]/g, ''))) {
        if (p.mark) { if (map[p.mark[0]]) ps.push([p.mark[0]]); continue; }
        for (const s of syllables(p.text)) {
          const m = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?([a-zv]+)([0-5])$/.exec(s);
          if (m) ps.push([m[1] || 'Ø', m[2], m[3] === '0' ? '5' : m[3]]);
        }
      }
      for (const group of ps) seq.push(...group.flatMap((g) => map[g] || []), ...map._);
      ps = ps.map((g) => g.join('')).join(' ');
    } else {
      ps = (await espeakPhonemes(text, config.espeak.voice)).replace(/[“”"()]/g, '').replace(/…/g, '.').replace(/—/g, ',')
        .replaceAll('^', '').normalize('NFD');
      const clusters = (config.vowel_clusters || []).map((c) => c.join(''));
      seq.push(...map._);
      for (let i = 0; i < ps.length;) {
        const unit = clusters.find((c) => ps.startsWith(c, i)) || String.fromCodePoint(ps.codePointAt(i));
        if (map[unit]) seq.push(...map[unit], ...map._);
        i += unit.length;
      }
    }
    seq.push(...map.$);
    const { noise_scale: noise, length_scale: length, noise_w: noiseW } = config.inference;
    const out = await model.run({
      input: ids(seq),
      input_lengths: new ort.Tensor('int64', BigInt64Array.of(BigInt(seq.length)), [1]),
      scales: new ort.Tensor('float32', Float32Array.of(noise, length, noiseW), [3]),
    });
    const samples = out[model.outputNames[0]].data;
    // Each voice was recorded at its own level; bring them to the same one.
    let peak = 0;
    for (const s of samples) peak = Math.max(peak, Math.abs(s));
    return { samples: peak > 0.01 ? samples.map((s) => (s / peak) * 0.8) : samples, rate: config.audio.sample_rate, phonemes: ps };
  }

  return {
    // Download and start what a voice needs, so making a clip afterwards takes its usual time.
    async load(voice) {
      const v = LANG_VOICES[voice];
      if (v.kind === 'kokoro') await getKokoro();
      else if (v.kind === 'kitten') await session(`${KITTEN}/kitten_tts_2_mini.onnx`, providers.kitten || ['webgpu', 'wasm']);
      else await session(`${PIPER}/${v.file}`, providers.piper || ['wasm']);
    },
    // { samples, rate, phonemes }
    generate(text, voice) {
      const v = LANG_VOICES[voice];
      if (v.kind === 'kokoro') return kokoro(v, voice, text);
      return v.kind === 'kitten' ? kitten(v, text) : piper(v, text);
    },
  };
}

export function toWav({ samples, rate }) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}
