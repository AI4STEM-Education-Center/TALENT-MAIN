"""Candidate selection. The platform requests do not contain gold answers or interval bounds."""

import csv
import hashlib
import json
import sqlite3
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from compare import CLIPS, QUESTIONS, ask, context, covers, lexical, prompt_for

__all__ = [
    "CLIPS",
    "HERE",
    "QUESTIONS",
    "ask",
    "candidates",
    "cases",
    "context",
    "covers",
    "prompt_for",
    "query",
]


def cases():
    path = HERE / "cases.csv"
    assert (
        hashlib.sha256(path.read_bytes()).hexdigest()
        == "59636ea339406b6960d5704fae9aaa3b3aaacc275a9746ebd84d75a4efdd6b96"
    )
    with path.open() as f:
        return list(csv.DictReader(f))


def query(row):
    return row["concept"] + ". " + row["request"]


def distinct(order, n):
    keep = []
    for j in order:
        v, s, *_ = CLIPS[j]
        if not any(v == CLIPS[i][0] and abs(s - CLIPS[i][1]) < 20 for i in keep):
            keep.append(j)
            if len(keep) == n:
                break
    return keep


def candidates(p):
    db = sqlite3.connect(":memory:")
    db.execute(
        "CREATE VIRTUAL TABLE docs USING fts5(body, tokenize='porter unicode61')"
    )
    db.executemany("INSERT INTO docs VALUES(?)", [(r[3],) for r in CLIPS])
    with (
        np.load(HERE.parent / "results/vectors.npz") as old,
        np.load(p / "queries.npz") as new,
    ):
        doc = old["b_v"]
        media = old["c_v"]
        for row in cases():
            qid = row["id"]
            x = new[qid]
            t = time.perf_counter()
            mm = np.argsort(-(media @ x), kind="stable").tolist()
            a = distinct(mm, 3)
            mid = time.perf_counter()
            text = np.argsort(-(doc @ x), kind="stable").tolist()
            words = lexical(db, query(row))
            rrf = {}
            for ranking in (mm, text, words):
                for k, j in enumerate(ranking[:10], 1):
                    rrf[j] = rrf.get(j, 0) + 1 / (10 + k)
            union = sorted(rrf, key=lambda j: (-rrf[j], j))
            pool = distinct(union, 5)
            assert 3 <= len(pool) <= 5
            yield {
                "id": qid,
                "base": a,
                "pool": pool,
                "weights": rrf,
                "first_ms": (mid - t) * 1000,
                "hybrid_ms": (time.perf_counter() - t) * 1000,
                "query_ms": float(new[qid + "_ms"]),
            }


if __name__ == "__main__":
    p = Path(sys.argv[1])
    (p / "pool.json").write_text(json.dumps(list(candidates(p)), indent=1))
