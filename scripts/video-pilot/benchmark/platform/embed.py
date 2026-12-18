"""Encode only the realistic request and concept text. Reuse unmodified media and description vectors."""

import sys
import time
from pathlib import Path

import numpy as np
import torch
from pool import cases, query
from transformers import AutoModel, AutoProcessor

p = Path(sys.argv[1])
torch.set_num_threads(12)
proc = AutoProcessor.from_pretrained(
    p / "model", local_files_only=True, trust_remote_code=True
)
model = (
    AutoModel.from_pretrained(
        p / "model",
        local_files_only=True,
        trust_remote_code=True,
        dtype=torch.float32,
        attn_implementation="sdpa",
    )
    .float()
    .eval()
)
data = {}
with torch.inference_mode():
    for row in cases():
        request = query(row)
        t = time.perf_counter()
        x = model(**proc(text=request)).embeddings[0].float().numpy()
        assert x.shape == (1024,) and 0.95 < np.linalg.norm(x) < 1.05
        data[row["id"]] = x / np.linalg.norm(x)
        data[row["id"] + "_ms"] = 1000 * (time.perf_counter() - t)
        print(row["id"], data[row["id"] + "_ms"], flush=True)
np.savez_compressed(p / "queries.npz", **data)
