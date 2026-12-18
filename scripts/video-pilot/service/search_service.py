"""Local video search service for TALENT (runs on the model host, never on EC2).

Holds the two Tencent WeMM vector indexes per *revision* (description text and
audio+video) and a warm text-query encoder. TALENT sends a short query plus an
allow-list of revision IDs; ranking happens only over those revisions, so an
inaccessible near-duplicate can never take a top-k slot.

Endpoints (all JSON, bearer token required, loopback only by default):

  GET    /health                      encoder status and staged revision count
  POST   /revisions/stage             stage vectors for a revision
  DELETE /revisions/<revisionId>      remove a revision's vectors
  POST   /search                      cosine rankings over allowed revisions

Staging sources:
  "pilot"  copy the December pilot's saved vectors for a known YouTube ID
           (scripts/video-pilot/benchmark/results/vectors.npz). Text windows
           whose body changed (teacher correction) are re-embedded when the
           encoder is ready; their media vector is kept.
  "text"   embed the provided window bodies (no media vectors: never invent a
           missing modality).

Run (uses the pinned benchmark runtime, CPU only):

  VIDEO_SEARCH_TOKEN=... uv run --project scripts/video-pilot/benchmark/runtime \
      python scripts/video-pilot/service/search_service.py

Environment:
  VIDEO_SEARCH_TOKEN    required bearer token (per environment)
  VIDEO_SEARCH_PORT     default 11460
  VIDEO_SEARCH_HOST     default 127.0.0.1
  VIDEO_SEARCH_ENV      environment label, default "dev" (index dirs are split by it)
  VIDEO_INDEX_DIR       default ~/.local/share/talent-video/index
  VIDEO_ENCODER_PATH    WeMM checkpoint dir; default ~/.cache/talent-video/models/wemm
  VIDEO_ENCODER         "auto" (default) | "off"
  VIDEO_THREADS         torch threads, default 8
"""

from __future__ import annotations

import csv
import hashlib
import hmac
import itertools
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

PILOT = Path(__file__).resolve().parent.parent
SOURCES = ["hTz_rGP4v9Y", "iaauRiRX4do", "0efXaBr_JcU"]
REVISION = "027287f57de3d701f73361bfd35a141c997ebd81"
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MAX_QUERY_CHARS = 600
MAX_REVISIONS = 500

TOKEN = os.environ.get("VIDEO_SEARCH_TOKEN", "")
ENV = os.environ.get("VIDEO_SEARCH_ENV", "dev")
INDEX_DIR = (
    Path(
        os.environ.get(
            "VIDEO_INDEX_DIR", Path.home() / ".local/share/talent-video/index"
        )
    )
    / ENV
)
ENCODER_PATH = Path(
    os.environ.get(
        "VIDEO_ENCODER_PATH", Path.home() / ".cache/talent-video/models/wemm"
    )
)


def pilot_windows():
    """(youtubeId, startSec, endSec, body) in vectors.npz row order."""
    rows = [
        json.loads(line)
        for line in (PILOT / "results/descriptions.jsonl").read_text().splitlines()
    ]
    for vid in SOURCES:
        seq = sorted((r for r in rows if r["video"] == vid), key=lambda r: r["start"])
        for a, b in itertools.pairwise(seq):
            yield vid, a["start"], b["end"], a["body"] + "\n" + b["body"]


class Encoder:
    def __init__(self):
        self.state = "off"
        self.error = None
        self.lock = threading.Lock()
        self.model = None
        self.proc = None
        self.frozen = {}
        self._load_frozen()

    def _load_frozen(self):
        """Frozen benchmark query vectors, keyed by their exact request text."""
        cases = PILOT / "benchmark/platform/cases.csv"
        vectors = PILOT / "benchmark/platform/results/queries.npz"
        if not (cases.exists() and vectors.exists()):
            return
        with cases.open() as f, np.load(vectors) as z:
            for row in csv.DictReader(f):
                text = row["concept"] + ". " + row["request"]
                self.frozen[normalize(text)] = z[row["id"]].astype(np.float32)

    def start(self):
        if os.environ.get("VIDEO_ENCODER", "auto") == "off":
            return
        if not (ENCODER_PATH / "config.json").exists():
            self.error = f"no checkpoint at {ENCODER_PATH}"
            return
        self.state = "loading"
        threading.Thread(target=self._load, daemon=True).start()

    def _load(self):
        try:
            import torch
            from transformers import AutoModel, AutoProcessor

            torch.set_num_threads(int(os.environ.get("VIDEO_THREADS", "8")))
            self.proc = AutoProcessor.from_pretrained(
                ENCODER_PATH, local_files_only=True, trust_remote_code=True
            )
            self.model = (
                AutoModel.from_pretrained(
                    ENCODER_PATH,
                    local_files_only=True,
                    trust_remote_code=True,
                    dtype=torch.float32,
                    attn_implementation="sdpa",
                )
                .float()
                .eval()
            )
            self._torch = torch
            # Warm the encoder once so the first teacher query is not cold.
            self.encode_text("warm up")
            self.state = "ready"
            print("[search] encoder ready", flush=True)
        except Exception as exc:  # pragma: no cover - environment dependent
            self.state = "failed"
            self.error = f"{type(exc).__name__}: {exc}"[:300]
            print("[search] encoder failed:", self.error, flush=True)

    def encode_text(self, text: str) -> np.ndarray:
        with self.lock, self._torch.inference_mode():
            x = self.model(**self.proc(text=text)).embeddings[0].float().numpy()
        n = np.linalg.norm(x)
        if not (x.shape == (1024,) and np.isfinite(x).all() and n > 0):
            raise ValueError("bad embedding")
        return (x / n).astype(np.float32)

    def query(self, text: str):
        if self.state == "ready":
            return self.encode_text(text), "wemm"
        hit = self.frozen.get(normalize(text))
        if hit is not None:
            return hit, "frozen-benchmark"
        return None, self.state


def normalize(text: str) -> str:
    return " ".join(text.split()).strip().lower()


ENCODER = Encoder()
INDEX_LOCK = threading.Lock()
INDEX: dict[str, dict] = {}


def load_index():
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    for path in INDEX_DIR.glob("*.npz"):
        with np.load(path, allow_pickle=False) as z:
            INDEX[path.stem] = {
                "keys": [str(k) for k in z["keys"]],
                "text": z["text"].astype(np.float32),
                "media": z["media"].astype(np.float32),
                "has_media": z["has_media"].astype(bool),
            }


def stage(body: dict) -> dict:
    revision_id = body.get("revisionId", "")
    if not SAFE_ID.match(revision_id):
        raise ValueError("invalid revisionId")
    windows = body.get("windows") or []
    if not isinstance(windows, list) or not 0 < len(windows) <= 2000:
        raise ValueError("windows must be a non-empty list")
    source = body.get("source")
    keys, text, media, has_media = [], [], [], []
    if source == "pilot":
        vid = body.get("youtubeId")
        if vid not in SOURCES:
            raise ValueError("not a pilot video")
        with np.load(PILOT / "benchmark/results/vectors.npz") as z:
            doc, av = z["b_v"], z["c_v"]
        pilot = {
            (v, int(s)): (i, b) for i, (v, s, _e, b) in enumerate(pilot_windows())
        }
        for w in windows:
            key, start, body_text = (
                str(w["key"]),
                int(w["startMs"]) // 1000,
                str(w["body"]),
            )
            if not SAFE_ID.match(key):
                raise ValueError("invalid window key")
            row = pilot.get((vid, start))
            if row is None:
                raise ValueError(f"no pilot window at {start}s")
            i, original = row
            vec = doc[i]
            if normalize(body_text) != normalize(original):
                if ENCODER.state != "ready":
                    raise RuntimeError("encoder unavailable for corrected text")
                vec = ENCODER.encode_text(body_text)
            keys.append(key)
            text.append(vec)
            media.append(av[i])
            has_media.append(True)
    elif source == "text":
        if ENCODER.state != "ready":
            raise RuntimeError("encoder unavailable")
        for w in windows:
            key = str(w["key"])
            if not SAFE_ID.match(key):
                raise ValueError("invalid window key")
            keys.append(key)
            text.append(ENCODER.encode_text(str(w["body"])[:4000]))
            media.append(np.zeros(1024, np.float32))
            has_media.append(False)
    else:
        raise ValueError("unknown source")
    entry = {
        "keys": keys,
        "text": np.stack(text).astype(np.float32),
        "media": np.stack(media).astype(np.float32),
        "has_media": np.array(has_media, bool),
    }
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    tmp = INDEX_DIR / f".{revision_id}.tmp.npz"
    np.savez(tmp, keys=np.array(keys), **{k: entry[k] for k in ("text", "media", "has_media")})
    os.replace(tmp, INDEX_DIR / f"{revision_id}.npz")
    with INDEX_LOCK:
        INDEX[revision_id] = entry
    return {"revisionId": revision_id, "staged": len(keys), "media": int(sum(has_media))}


def remove(revision_id: str) -> dict:
    if not SAFE_ID.match(revision_id):
        raise ValueError("invalid revisionId")
    with INDEX_LOCK:
        INDEX.pop(revision_id, None)
    (INDEX_DIR / f"{revision_id}.npz").unlink(missing_ok=True)
    return {"removed": revision_id}


def search(body: dict) -> dict:
    t0 = time.perf_counter()
    query = str(body.get("query", ""))[:MAX_QUERY_CHARS]
    allowed = body.get("revisionIds") or []
    k = max(1, min(int(body.get("k", 10)), 50))
    if not query.strip():
        raise ValueError("empty query")
    if not isinstance(allowed, list) or len(allowed) > MAX_REVISIONS:
        raise ValueError("invalid revisionIds")
    allowed = [r for r in allowed if isinstance(r, str) and SAFE_ID.match(r)]
    with INDEX_LOCK:
        present = {r: INDEX[r] for r in allowed if r in INDEX}
    missing = [r for r in allowed if r not in present]
    vec, encoder = ENCODER.query(query)
    out = {"encoder": encoder, "missing": missing, "text": [], "media": []}
    if vec is None or not present:
        out["ms"] = round(1000 * (time.perf_counter() - t0), 1)
        return out
    t1 = time.perf_counter()
    refs, text, media, has_media = [], [], [], []
    for rid, e in present.items():
        refs += [(rid, key) for key in e["keys"]]
        text.append(e["text"])
        media.append(e["media"])
        has_media.append(e["has_media"])
    text, media, has_media = (
        np.concatenate(text),
        np.concatenate(media),
        np.concatenate(has_media),
    )
    for name, matrix, mask in (("text", text, None), ("media", media, has_media)):
        scores = matrix @ vec
        order = np.argsort(-scores, kind="stable")
        ranked = [j for j in order if mask is None or mask[j]][:k]
        out[name] = [
            {"revisionId": refs[j][0], "key": refs[j][1], "score": round(float(scores[j]), 5)}
            for j in ranked
        ]
    out["ms"] = round(1000 * (time.perf_counter() - t0), 1)
    out["rankMs"] = round(1000 * (time.perf_counter() - t1), 2)
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "talent-video-search/1"

    def log_message(self, fmt, *args):  # never log query text
        sys.stderr.write(f"[search] {self.command} {self.path.split('?')[0]} {args[1] if len(args) > 1 else ''}\n")

    def _authorized(self) -> bool:
        header = self.headers.get("Authorization", "")
        return bool(TOKEN) and hmac.compare_digest(header, f"Bearer {TOKEN}")

    def _send(self, status: int, payload: dict):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict:
        n = int(self.headers.get("Content-Length", "0"))
        if n > 2_000_000:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def _dispatch(self, fn):
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        try:
            self._send(200, fn())
        except (ValueError, KeyError, TypeError) as exc:
            self._send(400, {"error": str(exc)[:200]})
        except RuntimeError as exc:
            self._send(503, {"error": str(exc)[:200]})

    def do_GET(self):
        if self.path == "/health":
            return self._dispatch(
                lambda: {
                    "env": ENV,
                    "encoder": ENCODER.state,
                    "encoderError": ENCODER.error,
                    "frozenQueries": len(ENCODER.frozen),
                    "revisions": len(INDEX),
                    "encoderRevision": REVISION,
                }
            )
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/search":
            return self._dispatch(lambda: search(self._body()))
        if self.path == "/revisions/stage":
            return self._dispatch(lambda: stage(self._body()))
        self._send(404, {"error": "not found"})

    def do_DELETE(self):
        m = re.fullmatch(r"/revisions/([A-Za-z0-9_-]+)", self.path)
        if m:
            return self._dispatch(lambda: remove(m[1]))
        self._send(404, {"error": "not found"})


def main():
    if not TOKEN:
        sys.exit("VIDEO_SEARCH_TOKEN is required")
    load_index()
    ENCODER.start()
    host = os.environ.get("VIDEO_SEARCH_HOST", "127.0.0.1")
    port = int(os.environ.get("VIDEO_SEARCH_PORT", "11460"))
    print(
        f"[search] env={ENV} revisions={len(INDEX)} listening on {host}:{port}",
        flush=True,
    )
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()

# Keep hashlib imported for callers that verify vector files.
_ = hashlib
