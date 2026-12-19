# TARS // Endurance Interface

A local-first, retro cassette-futurism web interface for **TARS**, powered by a **Rust + WebAssembly** conversation core and **Piper** neural text-to-speech.

It runs completely offline on your machine with a lightweight Python server (`server.py` + local Piper `.onnx` model) or as a static site on **GitHub Pages** using in-browser neural TTS (`@diffusionstudio/vits-web`) cached directly in the browser.

---

## Features

- **Rust + WebAssembly Core** — Compiled to `pkg/` with `wasm-pack`, handling responses, humor/honesty/trust/discretion personality state, and topic tracking client-side.
- **4-Tier Voice Output Fallback Chain**
  1. **Local Piper Server (`server.py`)** — Fast, offline in-memory synthesis via `piper-tts` (`en_US-bryce-medium.onnx`).
  2. **In-Browser Piper (WebAssembly)** — Zero-backend neural voice via `@diffusionstudio/vits-web@1.0.3`, cached once in OPFS for static hosting / GitHub Pages.
  3. **OS Speech Synthesis** — Automatic fallback to built-in browser/system voices.
  4. **Visual Waveform Simulation** — Animated speaking slit if no audio backend is available.
- **On-Device Speech-to-Text (MIC)** — Uses the browser's `SpeechRecognition` API with native support for the on-device `available()` / `install()` / `processLocally` workflow (desktop **Brave 1.100+** and **Firefox 160+**), plus legacy Chrome/Edge/Safari support.
- **Interactive Hardware Console** — Responsive desktop and mobile layout featuring a 4-slab hinged monolith visualizer, live Web Audio frequency analyser waveform, optional TARS intercom EQ filter, quick command chips, and personality matrix sliders.

---



## Prerequisites

- **Rust & Cargo** (`rustup`)
- **`wasm-pack`** (`cargo install wasm-pack` or via your package manager)
- **Python 3.10+** (for local Piper TTS server)
- **`piper-tts`** (installed inside `.venv`)
- A modern browser (**Firefox 160+**, **Brave 1.100+**, **Chrome**, **Edge**, or **Safari**)

---

## Build Process (Rust → WebAssembly)

Whenever you change `src/lib.rs`, rebuild the Wasm bundle into `pkg/`:

```bash
cd ~/codes/TARS
wasm-pack build --target web --out-name TARS
```

Verify that both output files exist:

```bash
ls -lh pkg/TARS.js pkg/TARS_bg.wasm
```

---

## Local Setup & Running (`server.py` + Piper TTS)

### 1. Create a Python virtual environment and install `piper-tts`

```bash
cd ~/codes/TARS
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip piper-tts
```

### 2. Download the Piper voice model (`en_US-bryce-medium`)

```bash
mkdir -p voices

python3 -m piper_tts.download_voices --data-dir voices en_US-bryce-medium \
  || python3 -m piper.download_voices --data-dir voices en_US-bryce-medium \
  || (curl -L -o voices/en_US-bryce-medium.onnx "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/bryce/medium/en_US-bryce-medium.onnx" \
   && curl -L -o voices/en_US-bryce-medium.onnx.json "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/bryce/medium/en_US-bryce-medium.onnx.json")
```

Verify both files exist (`en_US-bryce-medium.onnx` ~63.5 MB and `en_US-bryce-medium.onnx.json` ~5 KB):

```bash
ls -lh voices/
```

### 3. Start the local server

```bash
source .venv/bin/activate
python server.py
```

By default `server.py` binds strictly to `127.0.0.1:8080` and picks the first valid `.onnx` + `.onnx.json` pair in `voices/`. You can override the port or voice model with environment variables:

```bash
PORT=8081 TARS_VOICE=voices/en_US-bryce-medium.onnx python server.py
```

Open **`http://localhost:8080`** and do a hard refresh (`Ctrl+Shift+R`). The **AUDIO** readout should display:

```text
LOCAL: en_US-bryce-medium.onnx
```

Click **TEST VOICE** to verify Piper audio output and the live waveform visualizer.

---

## Enabling Microphone Input (On-Device STT)

Voice output works out of the box in all browsers. For the **MIC** button on privacy-focused desktop browsers:

- **Firefox (160+):** Make sure on-device speech recognition is enabled in Firefox's **AI Controls** settings. Click **MIC** and approve the one-time ~141 MB local English model download prompt (managed under `about:addons` → *Manage On-Device AI Models*).
- **Brave (1.100+):** Open `brave://settings/privacy` → **On-device speech recognition** and enable **English** (if missing, enable `brave://flags/#brave-on-device-speech-recognition` and relaunch). Confirm **Brave On-Device Speech Models** in `brave://components` is no longer at `0.0.0.0`.
- **Chrome / Edge / Safari:** Works automatically with the standard Web Speech API.

---

