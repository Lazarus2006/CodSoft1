import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import wave
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
VOICES_DIR = ROOT / "voices"
PORT = int(os.environ.get("PORT", "8080"))
MAX_BODY = 8192
MAX_TEXT = 700

_lock = threading.Lock()
_voice = None
_model_path: Path | None = None
_piper_pkg: str | None = None   
_piper_bin: str | None = None
_init_error: str | None = None


def find_model() -> Path | None:
    env_model = os.environ.get("TARS_VOICE")
    if env_model:
        p = Path(env_model).expanduser().resolve()
        return p if p.is_file() else None
    if not VOICES_DIR.is_dir():
        return None
    candidates = sorted(VOICES_DIR.glob("*.onnx"))
    for c in candidates:
        if Path(f"{c}.json").is_file():
            return c
    return candidates[0] if candidates else None


def init_tts() -> None:
    global _voice, _model_path, _piper_pkg, _piper_bin, _init_error
    _model_path = find_model()
    _piper_bin = shutil.which("piper")

    if not _model_path:
        _init_error = "No .onnx model found in ./voices/"
        print(f"[TARS] {_init_error}")
        return

    json_cfg = Path(f"{_model_path}.json")
    if not json_cfg.is_file():
        _init_error = f"Missing config file: {json_cfg.name}"
        print(f"[TARS] {_init_error}")
        return

    print(f"[TARS] Model found: {_model_path.name}")

    for mod_name in ("piper_tts", "piper"):
        try:
            mod = __import__(mod_name, fromlist=["PiperVoice"])
            cls = getattr(mod, "PiperVoice")
            _voice = cls.load(str(_model_path))
            _piper_pkg = mod_name
            _init_error = None
            print(f"[TARS] Loaded Piper in-memory via `{mod_name}` (fast mode).")
            return
        except ModuleNotFoundError:
            continue
        except Exception as exc:
            _init_error = f"{mod_name} load failed: {exc}"
            print(f"[TARS] {_init_error}")

    if _piper_bin:
        print(f"[TARS] Using Piper CLI fallback: {_piper_bin}")
        _init_error = None
    else:
        print("[TARS] `piper-tts` not found in this Python environment. Activate .venv or run `pip install piper-tts`.")


def synthesize_wav(text: str) -> bytes:
    if not _model_path:
        raise RuntimeError("No .onnx model found in ./voices/")

    if _voice is not None:
        buf = io.BytesIO()
        with _lock:
            with wave.open(buf, "wb") as wf:
                if hasattr(_voice, "synthesize_wav"):
                    _voice.synthesize_wav(text, wf)
                else:
                    _voice.synthesize(text, wf)
        return buf.getvalue()

    if _piper_bin:
        cmd = [_piper_bin, "-m", str(_model_path)]
    else:
        raise RuntimeError("piper-tts is not installed in this Python interpreter.")    

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp_path = tmp.name
        proc = subprocess.run(
            cmd + ["-f", tmp_path],
            input=text.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
            check=False,
        )
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(err or "Piper CLI exited with non-zero status.")
        return Path(tmp_path).read_bytes()
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


class TarsHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".json": "application/json",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self) -> None:
        path = urlparse(self.path).path.lower()
        if path in ("/", "") or path.endswith((".html", ".js", ".mjs", ".css", ".wasm", ".json")):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        super().end_headers()

    def send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if path == "/health":
            has_cfg = _model_path is not None and Path(f"{_model_path}.json").is_file()
            ready = has_cfg and _init_error is None and (_voice is not None or _piper_bin is not None)
            mode = "memory" if (_voice is not None and ready) else ("cli" if (_piper_bin and ready) else "none")
            self.send_json(
                200,
                {
                    "tts_ready": ready,
                    "mode": mode,
                    "model": _model_path.name if _model_path else None,
                    "error": _init_error,
                },
            )
            return
        super().do_GET()

    def do_POST(self) -> None:
        if urlparse(self.path).path != "/tts":
            self.send_json(404, {"error": "Not found"})
            return

       if not _model_path or _init_error or (_voice is None and _piper_bin is None):
            self.send_json(503, {"error": _init_error or "Piper TTS is not ready."})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length"})
            return

        if length <= 0 or length > MAX_BODY:
            self.send_json(400, {"error": "Invalid payload size"})
            return

        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self.send_json(400, {"error": "Invalid JSON"})
            return

        text = " ".join(str(data.get("text", "")).split())[:MAX_TEXT]
        if not text:
            self.send_json(400, {"error": "Empty text"})
            return

        try:
            wav = synthesize_wav(text)
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})
            return

        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(wav)


def main() -> None:
    init_tts()
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), TarsHandler)
    except OSError as exc:
        print(f"[TARS] Failed to bind port {PORT}: {exc}")
        print(f"[TARS] Stop any old server on {PORT} or run: PORT=8081 python server.py")
        sys.exit(1)

    print(f"[TARS] Serving at http://localhost:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[TARS] Shutting down.")
        server.server_close()


if __name__ == "__main__":
    main()