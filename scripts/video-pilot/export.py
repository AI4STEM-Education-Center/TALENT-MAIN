"""Check the saved run and export its evidence and responses, without calling a model."""

import csv
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

from evaluate import KEY_HASH, search


def export(path):
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    assert db.execute("pragma integrity_check").fetchone()[0] == "ok"
    gold = Path("gold.csv")
    assert hashlib.sha256(gold.read_bytes()).hexdigest() == KEY_HASH
    with gold.open() as f:
        questions = {q["id"]: q for q in csv.DictReader(f)}
    durations = {v: s for v, s in db.execute("SELECT id,seconds FROM video")}
    assert len(durations) == 3 and sum(durations.values()) < 900
    results = []
    for row in db.execute("SELECT * FROM response ORDER BY id,mode"):
        q = questions[row["id"]]
        mode = row["mode"]
        hits = json.loads(row["candidates"])
        assert row["finish_reason"] == "stop"
        ranked = search(db, q["question"], mode.removesuffix("_extended"))
        assert len(hits) == len(ranked) <= 3
        for (v, s, e), (vid, start, end) in zip(hits, ranked, strict=True):
            assert (v, s) == (vid, start)
            assert e == min(
                durations[v], end + (10 if mode.endswith("_extended") else 0)
            )
            assert 0 <= s < e <= durations[v]
        rank = next(
            (
                k
                for k, (v, s, e) in enumerate(hits, 1)
                if v == q["video"] and s <= int(q["start"]) and e >= int(q["end"])
            ),
            None,
        )
        results.append({**dict(row), "candidates": hits, "gold_rank": rank})
    assert len(results) == 4 * len(questions) == 56
    with (path.parent / "responses.jsonl").open("w") as f:
        for r in results:
            print(json.dumps(r, ensure_ascii=False), file=f)
    with (path.parent / "segments.jsonl").open("w") as f:
        for row in db.execute("SELECT * FROM segment ORDER BY video,start"):
            assert row["finish_reason"] == "stop"
            print(
                json.dumps(
                    {**dict(row), "frame_seconds": json.loads(row["frame_seconds"])},
                    ensure_ascii=False,
                ),
                file=f,
            )
    for mode in sorted({r["mode"] for r in results}):
        rows = [r for r in results if r["mode"] == mode]
        print(
            mode,
            "first",
            sum(r["gold_rank"] == 1 for r in rows),
            "top three",
            sum(bool(r["gold_rank"]) for r in rows),
            "controls",
            sum(
                r["answer"] == "INSUFFICIENT" and r["id"].startswith("N") for r in rows
            ),
        )


if __name__ == "__main__":
    export(Path(sys.argv[1]))
