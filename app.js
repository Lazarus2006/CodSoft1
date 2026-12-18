import init, { TarsBot } from './pkg/TARS.js';

const PARAMS = ['humor', 'honesty', 'trust', 'discretion'];
const $ = (s) => document.querySelector(s);
const log = $('#log'), input = $('#input'), micBtn = $('#mic'), voiceState = $('#voice-state');

let bot = null;
let voiceOn = false;
let isListening = false;
let isSpeaking = false;
let awaitingReply = false;

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;

if (SpeechRecognition) {
    recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.continuous = false;

    recognition.onstart = () => {
        isListening = true;
        setVoiceState('VOICE: LISTENING...');
    };

    recognition.onresult = (event) => {
        const transcript = event.results[event.resultIndex][0].transcript;
        onUserSpeech(transcript);
    };

    recognition.onerror = (event) => {
        isListening = false;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            voiceOn = false;
            updateMicBtn();
            setVoiceState('VOICE: MIC BLOCKED (allow mic in browser)');
        } else if (event.error === 'no-speech' && voiceOn && !awaitingReply && !isSpeaking) {
            voiceOn = false;
            updateMicBtn();
            setVoiceState('VOICE: NO SPEECH (click MIC to talk)');
        } else if (event.error !== 'aborted') {
            setVoiceState(`VOICE: STT ${event.error.toUpperCase()}`);
        }
    };

    recognition.onend = () => {
        isListening = false;
        if (!awaitingReply && !isSpeaking && !voiceOn) {
            updateMicBtn();
        }
    };
}

function setVoiceState(text) {
    voiceState.textContent = text;
}

function updateMicBtn() {
    micBtn.setAttribute('aria-pressed', String(voiceOn));
    micBtn.textContent = voiceOn ? 'STOP' : 'MIC';
}

function startListening() {
    if (!recognition || !voiceOn || isListening || isSpeaking) return;
    try {
        recognition.start();
    } catch {
        // Ignore if browser hasn't finished releasing previous session.
    }
}

function stopListening() {
    if (!recognition || !isListening) return;
    try {
        recognition.stop();
    } catch {}
}

function addMsg(who, text) {
    const el = document.createElement('div');
    el.className = `msg ${who}`;
    const tag = document.createElement('b');
    tag.textContent = who === 'tars' ? 'TARS' : 'YOU';
    el.append(tag, document.createTextNode(text));
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
}

function syncStatus() {
    for (const p of PARAMS) {
        $(`[data-param="${p}"]`).value = bot[p];
        $(`[data-out="${p}"]`).textContent = `${bot[p]}%`;
    }
}

function send(text) {
    text = text.trim();
    if (!text || !bot) return;
    addMsg('user', text);

    if (voiceOn) {
        awaitingReply = true;
        stopListening();
        setVoiceState('VOICE: PROCESSING...');
    }

    const reply = bot.respond(text);
    setTimeout(() => {
        addMsg('tars', reply);
        syncStatus();
        speakResponse(reply, () => {
            awaitingReply = false;
            if (voiceOn) {
                setTimeout(startListening, 250);
            }
        });
    }, 250);
}

/* ===== VOICE INTEGRATION HOOKS =====
 * Swap the body of speakResponse() with Piper TTS next session.
 */
export function onUserSpeech(transcript) {
    send(transcript);
}

export function speakResponse(text, onDone = () => {}) {
    if (!voiceOn || !('speechSynthesis' in window)) {
        onDone();
        return;
    }

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    const preferred =
        voices.find((v) => /en/i.test(v.lang) && /(google uk english male|daniel|alex|fred|david|english)/i.test(v.name)) ||
        voices.find((v) => /en/i.test(v.lang));

    if (preferred) utter.voice = preferred;
    utter.rate = 0.98;
    utter.pitch = 0.82; // slightly lower, flatter TARS-like delivery

    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        isSpeaking = false;
        onDone();
    };

    utter.onstart = () => {
        isSpeaking = true;
        setVoiceState('VOICE: SPEAKING...');
    };
    utter.onend = finish;
    utter.onerror = finish;

    // Fallback in case Linux speech synthesis silently skips onend.
    if (voices.length === 0) {
        setVoiceState('VOICE: NO LOCAL TTS VOICES FOUND');
    }

    window.speechSynthesis.speak(utter);
}

function toggleMic() {
    voiceOn = !voiceOn;
    updateMicBtn();

    if (!voiceOn) {
        awaitingReply = false;
        isSpeaking = false;
        if ('speechSynthesis' in window) window.speechSynthesis.cancel();
        stopListening();
        setVoiceState('VOICE: STANDBY');
        return;
    }

    if (!recognition) {
        setVoiceState('VOICE: TTS ON (STT unsupported in this browser)');
        return;
    }

    startListening();
}

async function main() {
    try {
        await init();
    } catch (err) {
        addMsg('tars', `Wasm failed to load: ${err.message}`);
        return;
    }

    bot = new TarsBot();
    window.TARS = { bot, onUserSpeech, speakResponse };

    for (const el of document.querySelectorAll('[data-param]')) {
        el.addEventListener('input', () => {
            bot[el.dataset.param] = Number(el.value);
            syncStatus();
        });
    }

    $('#form').addEventListener('submit', (e) => {
        e.preventDefault();
        send(input.value);
        input.value = '';
    });

    micBtn.addEventListener('click', toggleMic);

    syncStatus();
    addMsg('tars', `TARS online. Humor ${bot.humor}%, honesty ${bot.honesty}%. Click MIC to talk, or try "12 x 7".`);
}
main();