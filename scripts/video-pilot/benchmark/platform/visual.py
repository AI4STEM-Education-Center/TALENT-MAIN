"""Qwen3-VL-Reranker-2B with its official reranker template and final yes/no logit."""

import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from pool import CLIPS, cases, query
from transformers import AutoProcessor, Qwen3VLForConditionalGeneration


def main(p):
    torch.set_num_threads(16)
    proc = AutoProcessor.from_pretrained(p / "ranker", local_files_only=True)
    lm = (
        Qwen3VLForConditionalGeneration.from_pretrained(
            p / "ranker",
            local_files_only=True,
            attn_implementation="sdpa",
            dtype=torch.float32,
        )
        .float()
        .eval()
    )
    tok = proc.tokenizer.get_vocab()
    head = (lm.lm_head.weight[tok["yes"]] - lm.lm_head.weight[tok["no"]]).detach()
    # Prepare four time-ordered samples in a 2x2 contact sheet per indexed window.
    sheets = {}
    for v in sorted({c[0] for c in CLIPS}):
        decoded = subprocess.check_output(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-i",
                str(p / (v + ".mp4")),
                "-vf",
                "fps=1:round=up:start_time=0,scale=224:128",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ]
        )
        frames = np.frombuffer(decoded, np.uint8).reshape((-1, 128, 224, 3))
        for j, (vid, s, e, _) in enumerate(CLIPS):
            if v != vid:
                continue
            selected = frames[
                [
                    min(len(frames) - 1, int(s + (e - s) * f))
                    for f in (0.125, 0.375, 0.625, 0.875)
                ]
            ]
            sheets[j] = Image.fromarray(
                np.vstack([np.hstack(selected[:2]), np.hstack(selected[2:])])
            )
    dest = p / "visual"
    dest.mkdir(exist_ok=True)
    with torch.inference_mode():
        for row, entry in zip(
            cases(), json.loads((p / "pool.json").read_text()), strict=True
        ):
            assert row["id"] == entry["id"]
            for j in entry["pool"]:
                path = dest / f"{row['id']}-{j}.json"
                if path.exists():
                    continue
                start = time.perf_counter()
                msgs = [
                    {"role": "query", "content": query(row)},
                    {
                        "role": "document",
                        "content": [
                            {"type": "image"},
                            {"type": "text", "text": CLIPS[j][3]},
                        ],
                    },
                ]
                text = proc.apply_chat_template(
                    msgs,
                    chat_template="reranker",
                    tokenize=False,
                    add_generation_prompt=True,
                )
                data = proc(text=[text], images=[sheets[j]], return_tensors="pt")
                assert data["pixel_values"].numel() > 0
                logit = (
                    lm.model(**data, use_cache=False).last_hidden_state[0, -1] @ head
                ).item()
                assert np.isfinite(logit)
                info = {
                    "id": row["id"],
                    "j": j,
                    "logit": logit,
                    "ms": 1000 * (time.perf_counter() - start),
                }
                path.write_text(json.dumps(info))
                print(info, flush=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
