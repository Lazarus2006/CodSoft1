import init, { TarsBot } from './pkg/TARS.js';

const $ = (sel) => document.querySelector(sel);

const logEl = $('#log');
const form = $('#form');
const input = $('#input');
const badge = $('#badge');
const voicePill = $('#voice-pill');
const statusMsg = $('#statusmsg');
const voiceInfo = $('#voice-info');
const topicEl = $('#topic');
const clockEl = $('#clock');
const stateLabel = $('#tars-state-label');
const micBtn = $('#mic');
const sendBtn = $('#send');
const testBtn = $('#testvoice');
const webVoiceBtn = $('#webvoice');
const voiceBtn = $('#voiceout');
const eqBtn = $('#eq');
const waveG = $('#wave');
const progressWrap = $('#voice-progress');
const progressBar = $('#progress-bar');
const progressText = $('#progress-text');

const PARAMS = ['humor', 'honesty', 'trust', 'discretion'];
const S = {
  IDLE: 'IDLE',
  LISTENING: 'LISTENING',
  THINKING: 'THINKING',
  SPEAKING: 'SPEAKING',
};
const VITS_CDN = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/+esm';
const PREFERRED_PIPER_VOICES = [
  'en_US-bryce-medium',
  'en_US-ryan-medium',
  'en_GB-alan-medium',
  'en_US-lessac-medium',
];

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

/* ---------- State ---------- */
let bot = null;
let state = S.IDLE;
let ttsMode = 'sim'; // 'server' | 'webpiper' | 'browser' | 'sim'
let serverModel = null;
let serverError = null;
let webPiper = null;
let webVoiceId = 'en_US-bryce-medium';
let webVoiceBusy = false;
let sttBusy = false;
let useLocalSTT = false;
let voiceOut = true;
let eqOn = true;
let micOn = false;
let rec = null;
let listenTimer = null;
let progressTimer = null;
let speechToken = 0;
let ttsAbort = null;
let cancelFn = null;
let audioCtx = null;
let analyser = null;
let useAnalyser = false;
let voices = [];

function tickClock() {
  clockEl.textContent = new Date().toTimeString().slice(0, 8);
}
tickClock();
setInterval(tickClock, 1000);

/* ---------- UI Helpers ---------- */
function addMsg(role, text) {
  const wrap = document.createElement('div');
  wrap.className = `msg ${role}`;
  if (role !== 'sys') {
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = { tars: 'TARS', user: 'YOU', err: 'ERR' }[role] || role.toUpperCase();
    wrap.appendChild(who);
  }
  const body = document.createElement('span');
  body.textContent = String(text);
  wrap.appendChild(body);
  logEl.appendChild(wrap);
  logEl.scrollTop = logEl.scrollHeight;
}

function setState(next, msg) {
  state = next;
  document.body.dataset.state = next;
  badge.textContent = next;
  stateLabel.textContent = {
    IDLE: 'NOMINAL',
    LISTENING: 'LISTENING',
    THINKING: 'PROCESSING',
    SPEAKING: 'TRANSMITTING',
  }[next];
  statusMsg.textContent = msg || {
    IDLE: 'READY',
    LISTENING: 'SPEAK NOW…',
    THINKING: 'COMPUTING…',
    SPEAKING: 'TRANSMITTING AUDIO',
  }[next];
  micBtn.setAttribute('aria-pressed', String(micOn));
}

function setVoiceBadge() {
  if (ttsMode === 'server') {
    voicePill.textContent = 'VOICE: PIPER LOCAL';
    voicePill.className = 'pill ok';
    voiceInfo.textContent = serverModel ? `LOCAL: ${serverModel}` : 'LOCAL PIPER SERVER';
  } else if (ttsMode === 'webpiper') {
    voicePill.textContent = 'VOICE: PIPER WEB';
    voicePill.className = 'pill ok';
    voiceInfo.textContent = `BROWSER WASM (${webVoiceId})`;
    webVoiceBtn.textContent = 'WEB VOICE READY';
    webVoiceBtn.disabled = true;
  } else if (ttsMode === 'browser') {
    voicePill.textContent = 'VOICE: OS TTS';
    voicePill.className = 'pill ok';
    voiceInfo.textContent = `BROWSER SPEECH (${voices.length} VOICES)`;
  } else {
    voicePill.textContent = 'VOICE: NO ENGINE';
    voicePill.className = 'pill warn';
    voiceInfo.textContent = 'CLICK "LOAD WEB VOICE" OR RUN server.py';
  }
}

function syncSliders() {
  if (!bot) return;
  for (const p of PARAMS) {
    const v = Number(bot[p]);
    if (Number.isFinite(v)) {
      $(`#sl-${p}`).value = String(v);
      $(`#out-${p}`).textContent = `${v}%`;
    }
  }
  topicEl.textContent = bot.last_topic ? bot.last_topic.replace(/_/g, ' ') : '—';
}

/* ---------- Waveform Slit ---------- */
const NBARS = 24;
const bars = [];
const cur = new Float32Array(NBARS);
let lastBarColor = '';

(() => {
  const ns = 'http://www.w3.org/2000/svg';
  const x0 = 34;
  const x1 = 206;
  const step = (x1 - x0) / NBARS;
  for (let i = 0; i < NBARS; i++) {
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', (x0 + i * step).toFixed(2));
    r.setAttribute('width', (step * 0.6).toFixed(2));
    r.setAttribute('y', '109.5');
    r.setAttribute('height', '3');
    r.setAttribute('rx', '1');
    waveG.appendChild(r);
    bars.push(r);
  }
})();

const freq = new Uint8Array(64);
function animateWave(t) {
  const time = t / 1000;
  const barColor =
    state === S.LISTENING ? '#5fd4e8' : state === S.SPEAKING ? '#ffd27a' : '#e8a33d';
  if (barColor !== lastBarColor) {
    waveG.setAttribute('fill', barColor);
    lastBarColor = barColor;
  }

  for (let i = 0; i < NBARS; i++) {
    let target;
    if (state === S.SPEAKING && useAnalyser && analyser) {
      if (i === 0) analyser.getByteFrequencyData(freq);
      const bin = Math.min(freq.length - 1, Math.floor((i / NBARS) * freq.length * 0.65));
      target = Math.pow(freq[bin] / 255, 0.85);
    } else if (state === S.SPEAKING) {
      const env =
        0.55 + 0.45 * Math.abs(Math.sin(time * 5.2)) * Math.abs(Math.sin(time * 1.9 + 0.8));
      const ripples =
        0.5 + 0.5 * Math.sin(time * 13 + i * 1.2) * Math.sin(time * 8.4 - i * 0.6);
      target = Math.min(1, env * (0.2 + 0.8 * ripples));
    } else if (state === S.THINKING) {
      const head = ((time * 16) % (NBARS + 8)) - 4;
      target = Math.max(0.05, 0.82 - Math.abs(i - head) * 0.24);
    } else if (state === S.LISTENING) {
      target = 0.14 + 0.12 * (0.5 + 0.5 * Math.sin(time * 5 + i * 0.55));
    } else {
      target = 0.05 + 0.03 * (0.5 + 0.5 * Math.sin(time * 1.5 + i * 0.45));
    }
    cur[i] += (Math.min(1, Math.max(0, target)) - cur[i]) * 0.34;
    const h = 3 + cur[i] * 34;
    bars[i].setAttribute('height', h.toFixed(2));
    bars[i].setAttribute('y', (111 - h / 2).toFixed(2));
    bars[i].setAttribute('fill-opacity', (0.4 + cur[i] * 0.6).toFixed(2));
  }
  requestAnimationFrame(animateWave);
}
requestAnimationFrame(animateWave);

/* ---------- Audio Graph ---------- */
async function ensureAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Web Audio unsupported');
    audioCtx = new AC();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.68;
    analyser.connect(audioCtx.destination);
  }
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
  return audioCtx;
}

async function playWavArrayBuffer(arrayBuffer, token) {
  if (token !== speechToken) return;
  const ctx = await ensureAudio();
  if (token !== speechToken) return;

  const decoded = await ctx.decodeAudioData(arrayBuffer);
  if (token !== speechToken) return;

  await new Promise((resolve) => {
    const src = ctx.createBufferSource();
    src.buffer = decoded;
    const chain = [];

    if (eqOn) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 150;

      const pk = ctx.createBiquadFilter();
      pk.type = 'peaking';
      pk.frequency.value = 1800;
      pk.Q.value = 1.1;
      pk.gain.value = 3.5;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 4800;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 14;
      comp.ratio.value = 3.5;

      const gain = ctx.createGain();
      gain.gain.value = 1.15;

      chain.push(hp, pk, lp, comp, gain);
    }

    let node = src;
    for (const fx of chain) {
      node.connect(fx);
      node = fx;
    }
    node.connect(analyser);

    let finished = false;
    let thisCancel;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      if (cancelFn === thisCancel) cancelFn = null;
      useAnalyser = false;
      try { src.disconnect(); } catch {}
      for (const fx of chain) {
        try { fx.disconnect(); } catch {}
      }
      resolve();
    };

    thisCancel = () => {
      try { src.stop(); } catch {}
      cleanup();
    };

    src.onended = cleanup;
    cancelFn = thisCancel;
    useAnalyser = true;
    src.start(0);
  });
}

/* ---------- TTS Detection & In-Browser Piper ---------- */
function isLocalHost() {
  const h = location.hostname;
  if (h.endsWith('github.io')) return false;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

async function probeLocalServer() {
  serverModel = null;
  serverError = null;
  if (!isLocalHost()) return false;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const res = await fetch('/health', { cache: 'no-store', signal: ctl.signal });
    if (!res.ok) return false;
    const info = await res.json();
    if (info && info.tts_ready === true) {
      serverModel = info.model || null;
      return true;
    }
    if (info && info.error) serverError = String(info.error);
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function loadOsVoices() {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) return resolve([]);
    const list = speechSynthesis.getVoices();
    if (list.length) return resolve(list);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1200);
  });
}

async function importWebPiper() {
  if (webPiper) return webPiper;
  const mod = await import(VITS_CDN);
  webPiper = typeof mod.predict === 'function' ? mod : mod.default;
  if (!webPiper || typeof webPiper.predict !== 'function') {
    throw new Error('vits-web API unavailable from CDN.');
  }
  return webPiper;
}

async function checkCachedWebPiper() {
  if (ttsMode === 'server' || ttsMode === 'webpiper' || webVoiceBusy) return;
  try {
    const tts = await importWebPiper();
    if (typeof tts.stored !== 'function') return;
    const stored = await tts.stored();
    if (ttsMode === 'server' || ttsMode === 'webpiper' || webVoiceBusy) return;
    if (!Array.isArray(stored) || stored.length === 0) return;
    webVoiceId = PREFERRED_PIPER_VOICES.find((v) => stored.includes(v)) || stored[0];
    ttsMode = 'webpiper';
    setVoiceBadge();
    addMsg('sys', `CACHED BROWSER VOICE READY: ${webVoiceId}`);
  } catch {
    // Offline or blocked CDN; keep existing fallback.
  }
}

async function enableWebPiper() {
  if (webVoiceBusy) return;
  webVoiceBusy = true;
  webVoiceBtn.disabled = true;
  clearTimeout(progressTimer);
  progressWrap.hidden = false;
  progressBar.style.width = '0%';
  progressText.textContent = 'INITIALIZING…';

  try {
    await ensureAudio();
    const tts = await importWebPiper();

    if (typeof tts.voices === 'function') {
      try {
        const catalog = await tts.voices();
        const keys = Array.isArray(catalog)
          ? catalog.map((v) => v.key || v.id).filter(Boolean)
          : Object.keys(catalog || {});
        const pick =
          PREFERRED_PIPER_VOICES.find((id) => keys.includes(id)) ||
          keys.find((id) => /^en_US-.*medium/.test(id)) ||
          keys[0];
        if (pick) webVoiceId = pick;
      } catch {
        // Keep default webVoiceId.
      }
    }

    await tts.download(webVoiceId, (p) => {
      if (p && p.total) {
        const pct = Math.min(100, Math.round((p.loaded / p.total) * 100));
        progressBar.style.width = `${pct}%`;
        progressText.textContent = `CACHING ${webVoiceId} · ${pct}%`;
      } else {
        progressText.textContent = `DOWNLOADING ${webVoiceId}…`;
      }
    });

    ttsMode = 'webpiper';
    setVoiceBadge();
    progressBar.style.width = '100%';
    progressText.textContent = 'VOICE CACHED IN BROWSER';
    progressTimer = setTimeout(() => {
      progressWrap.hidden = true;
    }, 1600);
    addMsg('sys', `BROWSER PIPER VOICE LOADED (${webVoiceId}).`);

    if (state === S.IDLE) {
      abortListening();
      stopSpeaking();
      await speak('Browser neural voice online. All systems nominal.', speechToken);
    }
  } catch (err) {
    webVoiceBtn.disabled = false;
    progressText.textContent = 'FAILED';
    addMsg('err', `WEB VOICE LOAD FAILED: ${err && err.message ? err.message : err}`);
  } finally {
    webVoiceBusy = false;
  }
}

async function detectVoiceStack() {
  const serverOk = await probeLocalServer();
  voices = await loadOsVoices();

  if (serverOk) {
    ttsMode = 'server';
  } else {
    if (serverError) addMsg('sys', `LOCAL PIPER UNAVAILABLE: ${serverError}`);
    ttsMode = voices.length > 0 ? 'browser' : 'sim';
  }

  setVoiceBadge();

  if ('speechSynthesis' in window) {
    speechSynthesis.addEventListener('voiceschanged', () => {
      voices = speechSynthesis.getVoices();
      if (ttsMode === 'sim' && voices.length > 0) {
        ttsMode = 'browser';
        setVoiceBadge();
      }
    });
  }

  if (!serverOk && navigator.onLine) {
    checkCachedWebPiper();
  }
}

/* ---------- Speech Output & Cancellation ---------- */
function clearListenTimer() {
  if (listenTimer !== null) {
    clearTimeout(listenTimer);
    listenTimer = null;
  }
}

function abortListening() {
  clearListenTimer();
  if (rec) {
    const old = rec;
    rec = null; // detach before abort so stale events are ignored
    try { old.abort(); } catch {}
  }
}

function stopSpeaking() {
  speechToken++;
  useAnalyser = false;
  if (ttsAbort) {
    const ctl = ttsAbort;
    ttsAbort = null;
    ctl.abort();
  }
  if (cancelFn) {
    const fn = cancelFn;
    cancelFn = null;
    fn();
  }
  if ('speechSynthesis' in window) {
    try { speechSynthesis.cancel(); } catch {}
  }
}

async function speakServer(text, token) {
  const ctl = new AbortController();
  ttsAbort = ctl;
  let buf;
  try {
    const res = await fetch('/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errData = await res.json();
        if (errData && errData.error) detail = `${detail}: ${errData.error}`;
      } catch {}
      throw new Error(detail);
    }
    buf = await res.arrayBuffer();
  } finally {
    if (ttsAbort === ctl) ttsAbort = null;
  }
  if (token !== speechToken) return;
  await playWavArrayBuffer(buf, token);
}

async function speakWebPiper(text, token) {
  const tts = await importWebPiper();
  if (token !== speechToken) return;

  const sentences = text.match(/[^.!?]+[.!?]*/g) || [text];
  for (const part of sentences) {
    if (token !== speechToken) break;
    const chunk = part.trim();
    if (!chunk) continue;
    const blob = await tts.predict({ text: chunk, voiceId: webVoiceId });
    if (token !== speechToken) break;
    const buf = await blob.arrayBuffer();
    if (token !== speechToken) break;
    await playWavArrayBuffer(buf, token);
  }
}

function speakBrowser(text, token) {
  if (token !== speechToken) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    let thisCancel;
    let safety;

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safety);
      if (cancelFn === thisCancel) cancelFn = null;
      resolve();
    };

    const u = new SpeechSynthesisUtterance(text);
    const chosen =
      voices.find(
        (v) =>
          /en/i.test(v.lang) &&
          /(bryce|daniel|ryan|alan|david|alex|fred|google uk english male)/i.test(v.name)
      ) ||
      voices.find((v) => /^en/i.test(v.lang)) ||
      voices[0];
    if (chosen) u.voice = chosen;
    u.rate = 0.96;
    u.pitch = 0.78;
    u.onend = finish;
    u.onerror = finish;
    safety = setTimeout(finish, Math.min(20000, text.length * 120 + 4000));

    thisCancel = () => {
      try { speechSynthesis.cancel(); } catch {}
      finish();
    };
    cancelFn = thisCancel;

    try {
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch {
      finish();
    }
  });
}

function speakSim(text, token) {
  if (token !== speechToken) return Promise.resolve();
  return new Promise((resolve) => {
    let thisCancel;
    const dur = Math.min(9000, Math.max(1000, text.length * 48));
    const timer = setTimeout(() => {
      if (cancelFn === thisCancel) cancelFn = null;
      resolve();
    }, dur);

    thisCancel = () => {
      clearTimeout(timer);
      if (cancelFn === thisCancel) cancelFn = null;
      resolve();
    };
    cancelFn = thisCancel;
  });
}

async function speak(text, existingToken) {
  let token = existingToken;
  if (token === undefined) {
    stopSpeaking();
    token = speechToken;
  }
  if (token !== speechToken) return;

  setState(S.SPEAKING);
  try {
    if (ttsMode === 'server') {
      try {
        await speakServer(text, token);
        return;
      } catch (err) {
        if ((err && err.name === 'AbortError') || token !== speechToken) return;
        addMsg('sys', `LOCAL PIPER FAILED (${err.message}) — FALLING BACK.`);
        ttsMode = voices.length > 0 ? 'browser' : 'sim';
        setVoiceBadge();
      }
    }
    if (token !== speechToken) return;

    if (ttsMode === 'webpiper') {
      try {
        await speakWebPiper(text, token);
        return;
      } catch (err) {
        if (token !== speechToken) return;
        addMsg('sys', `WEB PIPER FAILED (${err.message}) — FALLING BACK.`);
        ttsMode = voices.length > 0 ? 'browser' : 'sim';
        setVoiceBadge();
      }
    }
    if (token !== speechToken) return;

    if (ttsMode === 'browser') {
      await speakBrowser(text, token);
      return;
    }

    await speakSim(text, token);
  } finally {
    if (token === speechToken) {
      cancelFn = null;
      useAnalyser = false;
      finishTurn();
    }
  }
}

/* ---------- Turn Flow ---------- */
function finishTurn() {
  clearListenTimer();
  setState(S.IDLE);
  if (micOn) {
    listenTimer = setTimeout(() => {
      listenTimer = null;
      if (micOn && state === S.IDLE && !rec && !sttBusy) startListening();
    }, 320);
  }
}

async function handleInput(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return;

  abortListening();
  stopSpeaking();
  const turnToken = speechToken;

  addMsg('user', clean);

  if (!bot) {
    addMsg('err', 'WASM CORE NOT LOADED — verify ./pkg/TARS.js and TARS_bg.wasm exist.');
    finishTurn();
    return;
  }

  setState(S.THINKING);
  let reply;
  try {
    reply = bot.respond(clean);
  } catch (err) {
    addMsg('err', `CORE ERROR: ${err && err.message ? err.message : err}`);
    finishTurn();
    return;
  }

  addMsg('tars', reply);
  syncSliders();

  if (voiceOut) {
    try { await ensureAudio(); } catch {}
    if (turnToken !== speechToken) return;
    if (!voiceOut) {
      finishTurn();
      return;
    }
    await speak(reply, turnToken);
  } else {
    finishTurn();
  }
}

/* ---------- Speech-to-Text (On-Device + Legacy Fallback) ---------- */
async function ensureOnDeviceSTT() {
  if (!SR || typeof SR.available !== 'function') return 'legacy';

  try {
    const opts = { langs: ['en-US'], processLocally: true };
    const status = await SR.available(opts);

    if (status === 'available') {
      useLocalSTT = true;
      return 'ready';
    }

    if (status === 'downloadable' || status === 'downloading') {
      if (typeof SR.install !== 'function') return 'unavailable';
      statusMsg.textContent = 'DOWNLOADING ON-DEVICE SPEECH MODEL…';
      addMsg('sys', 'ALLOW THE BROWSER PROMPT TO DOWNLOAD THE LOCAL ENGLISH SPEECH MODEL.');
      const ok = await SR.install(opts);
      if (ok) {
        useLocalSTT = true;
        addMsg('sys', 'LOCAL SPEECH MODEL READY.');
        return 'ready';
      }
      return 'declined';
    }

    return 'unavailable';
  } catch (err) {
    addMsg('sys', `LOCAL STT CHECK FAILED (${err && err.message ? err.message : err}).`);
    return 'unavailable';
  }
}

function startListening() {
  if (!SR) {
    micOn = false;
    setState(S.IDLE, 'MIC UNSUPPORTED IN THIS BROWSER');
    addMsg('sys', 'UPDATE TO FIREFOX 160+ OR BRAVE 1.100+ (DESKTOP).');
    return;
  }
  if (state === S.SPEAKING || state === S.THINKING || rec) return;

  clearListenTimer();
  const r = new SR();
  rec = r;
  r.lang = 'en-US';
  r.interimResults = true;
  r.continuous = false;
  if (useLocalSTT && 'processLocally' in r) {
    r.processLocally = true;
  }

  let collected = '';
  let fatal = false;

  r.onstart = () => {
    if (rec !== r) return;
    setState(S.LISTENING);
  };

  r.onresult = (e) => {
    if (rec !== r) return;
    const parts = [];
    for (let i = 0; i < e.results.length; i++) {
      const piece = e.results[i]?.[0]?.transcript?.trim();
      if (piece) parts.push(piece);
    }
    collected = parts.join(' ');
    input.value = collected;
  };

  r.onerror = (e) => {
    if (rec !== r) return;
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    fatal = true;
    const map = {
      'not-allowed': 'MIC BLOCKED — allow microphone permission in the address bar.',
      'service-not-allowed':
        'SPEECH PACK MISSING OR BLOCKED — check Firefox AI Controls or Brave On-device speech settings.',
      'language-not-supported': 'ENGLISH MODEL MISSING — download it in browser settings.',
      'network':
        'STT ERROR — no local speech model ready (check Firefox AI Controls / Brave brave://components).',
      'audio-capture': 'NO MICROPHONE DETECTED.',
    };
    const msg = map[e.error] || `MIC ERROR: ${e.error}`;
    addMsg('err', msg);
    statusMsg.textContent = msg;
  };

  r.onend = () => {
    if (rec !== r) return;
    rec = null;
    if (fatal) {
      micOn = false;
      setState(S.IDLE, statusMsg.textContent);
      return;
    }
    const text = collected.trim();
    if (text) {
      input.value = '';
      handleInput(text);
      return;
    }
    if (state === S.LISTENING) {
      setState(S.IDLE);
      if (micOn) {
        listenTimer = setTimeout(() => {
          listenTimer = null;
          if (micOn && state === S.IDLE && !rec && !sttBusy) startListening();
        }, 420);
      }
    }
  };

  try {
    r.start();
  } catch (err) {
    if (rec === r) rec = null;
    micOn = false;
    setState(S.IDLE, `MIC ERROR: ${err && err.message ? err.message : err}`);
  }
}

/* ---------- Events ---------- */
micBtn.addEventListener('click', async () => {
  if (sttBusy) return;

  if (micOn) {
    micOn = false;
    abortListening();
    if (state === S.LISTENING) setState(S.IDLE);
    else micBtn.setAttribute('aria-pressed', 'false');
    return;
  }

  if (!SR) {
    setState(S.IDLE, 'MIC UNSUPPORTED IN THIS BROWSER');
    addMsg('sys', 'UPDATE TO FIREFOX 160+ OR BRAVE 1.100+ (DESKTOP).');
    return;
  }

  // Trigger both before any await to preserve user activation.
  const sttPromise = ensureOnDeviceSTT();
  ensureAudio().catch(() => {});

  sttBusy = true;
  let sttState;
  try {
    sttState = await sttPromise;
  } finally {
    sttBusy = false;
  }

  if (sttState === 'declined' || sttState === 'unavailable') {
    micOn = false;
    const msg =
      sttState === 'declined'
        ? 'SPEECH MODEL DOWNLOAD CANCELLED'
        : 'ON-DEVICE STT UNAVAILABLE (CHECK FIREFOX AI CONTROLS)';
    setState(S.IDLE, msg);
    return;
  }

  micOn = true;
  micBtn.setAttribute('aria-pressed', 'true');
  if (state === S.IDLE) startListening();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value;
  input.value = '';
  handleInput(text);
});

$('#chips').addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (btn) handleInput(btn.dataset.prompt);
});

for (const p of PARAMS) {
  $(`#sl-${p}`).addEventListener('input', (e) => {
    const val = Number(e.target.value);
    $(`#out-${p}`).textContent = `${val}%`;
    if (bot) bot[p] = val;
  });
}

testBtn.addEventListener('click', async () => {
  abortListening();
  stopSpeaking();
  const turnToken = speechToken;

  const humor = bot ? ` Humor setting ${bot.humor} percent.` : '';
  const line = `TARS voice check complete.${humor} All systems nominal.`;
  addMsg('tars', line);

  try { await ensureAudio(); } catch {}
  if (turnToken !== speechToken) return;
  await speak(line, turnToken);
});

webVoiceBtn.addEventListener('click', enableWebPiper);

voiceBtn.addEventListener('click', () => {
  voiceOut = !voiceOut;
  voiceBtn.setAttribute('aria-pressed', String(voiceOut));
  voiceBtn.textContent = `VOICE: ${voiceOut ? 'ON' : 'OFF'}`;
  if (!voiceOut && state === S.SPEAKING) {
    stopSpeaking();
    finishTurn();
  }
});

eqBtn.addEventListener('click', () => {
  eqOn = !eqOn;
  eqBtn.setAttribute('aria-pressed', String(eqOn));
  eqBtn.textContent = `EQ: ${eqOn ? 'ON' : 'OFF'}`;
});

/* ---------- Boot ---------- */
(async function boot() {
  setState(S.THINKING, 'LOADING WASM CORE…');
  try {
    await init();
    bot = new TarsBot();
    window.TARS = {
      bot,
      handleInput,
      speak: (text) => {
        abortListening();
        stopSpeaking();
        return speak(String(text || ''), speechToken);
      },
    };
    syncSliders();
    addMsg(
      'tars',
      `TARS online. Humor ${bot.humor}%, honesty ${bot.honesty}%. Type, tap a chip, or press MIC.`
    );
  } catch (err) {
    addMsg('err', `WASM LOAD ERROR: ${err && err.message ? err.message : err}`);
    sendBtn.disabled = true;
  }

  statusMsg.textContent = 'PROBING VOICE ENGINE…';
  await detectVoiceStack();

  if (!SR) {
    addMsg('sys', 'MIC INPUT UNAVAILABLE IN THIS BROWSER — USE TEXT INPUT.');
  }
  setState(S.IDLE, bot ? 'READY' : 'CORE OFFLINE');
})();