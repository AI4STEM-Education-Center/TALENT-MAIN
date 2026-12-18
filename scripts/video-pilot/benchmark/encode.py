"""Run Tencent WeMM on the CPU in a separate uv environment, without changing the Qwen server."""

import csv
import hashlib
import itertools
import json
import resource
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
REVISION = "027287f57de3d701f73361bfd35a141c997ebd81"
SOURCES = ["hTz_rGP4v9Y", "iaauRiRX4do", "0efXaBr_JcU"]


def questions():
    for path, sha in [
        (
            ROOT.parent / "gold.csv",
            "7330739448d4d7cfe522f9f642e1a92b7dbf904ea344d3f7b72401c5b1155923",
        ),
        (
            ROOT / "extra.csv",
            "ac43026f8f8c6fcf677b74c17402fb2f72aeb7b85b8f508d5dd1927b295abf8b",
        ),
    ]:
        assert hashlib.sha256(path.read_bytes()).hexdigest() == sha
        with path.open() as f:
            yield from csv.DictReader(f)


def windows():
    rows = [
        json.loads(line)
        for line in (ROOT.parent / "results/descriptions.jsonl")
        .read_text()
        .splitlines()
    ]
    for vid in SOURCES:
        seq = sorted((r for r in rows if r["video"] == vid), key=lambda r: r["start"])
        for i, (a, b) in enumerate(itertools.pairwise(seq)):
            assert a["end"] == b["start"] and a["start"] == 10 * i
            yield (vid, a["start"], b["end"], a["body"] + "\n" + b["body"])


def main(folder):
    import torch
    from transformers import AutoModel, AutoProcessor

    torch.set_num_threads(12)
    model_path = folder / "model"
    if not model_path.exists():
        from huggingface_hub import snapshot_download

        snapshot_download(
            "tencent/WeMM-Embedding-Omni-0.9B", revision=REVISION, local_dir=model_path
        )
    start = time.monotonic()
    proc = AutoProcessor.from_pretrained(
        model_path, local_files_only=True, trust_remote_code=True
    )
    model = (
        AutoModel.from_pretrained(
            model_path,
            local_files_only=True,
            trust_remote_code=True,
            dtype=torch.float32,
            attn_implementation="sdpa",
        )
        .float()
        .eval()
    )
    print("Loaded", time.monotonic() - start, flush=True)

    @torch.inference_mode()
    def one(name, **x):
        out = folder / (name + ".npz")
        if out.exists():
            return
        t = time.monotonic()
        inputs = proc(**x)
        if "video" in x:
            assert (
                inputs["audio_lengths"].sum().item() > 0
                and inputs["pixel_values_videos"].numel() > 0
            )
        vec = model(**inputs).embeddings[0].float().numpy()
        assert (
            vec.shape == (1024,)
            and np.isfinite(vec).all()
            and 0.95 < np.linalg.norm(vec) < 1.05
        )
        vec /= np.linalg.norm(vec)
        elapsed = time.monotonic() - t
        np.savez(
            out,
            v=vec,
            elapsed=elapsed,
            tokens=inputs["input_ids"].shape[-1],
            frames=len(x.get("video", [])),
            samples=len(x.get("audio", ([],))[0]),
        )
        print(name, round(elapsed, 3), inputs["input_ids"].shape[-1], flush=True)

    for q in questions():
        one("q" + q["id"], text=q["question"])
    clips = list(windows())
    for i, (_, _, _, body) in enumerate(clips):
        one(f"b{i}", text=body)
    for v in SOURCES:

        def ff(*args, v=v):
            return subprocess.check_output(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-i",
                    str(folder / (v + ".mp4")),
                    *args,
                    "-",
                ]
            )

        t = time.monotonic()
        frames = (
            np.frombuffer(
                ff(
                    "-vf",
                    "fps=1:round=up:start_time=0,scale=320:192",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                ),
                np.uint8,
            )
            .copy()
            .reshape((-1, 192, 320, 3))
        )
        wave = np.frombuffer(
            ff("-ac", "1", "-ar", "16000", "-f", "f32le"), np.float32
        ).copy()
        print("decoded", v, len(frames), len(wave), time.monotonic() - t, flush=True)
        for i, (vid, s, e, _) in enumerate(clips):
            if vid != v:
                continue
            assert abs(len(wave) / 16000 - max(c[2] for c in clips if c[0] == v)) < 0.15
            one(
                f"c{i}",
                video=frames[s : s + 20],
                audio=(wave[s * 16000 : (s + 20) * 16000], 16000),
            )
    print(
        "peak_RSS_KiB", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss, flush=True
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
