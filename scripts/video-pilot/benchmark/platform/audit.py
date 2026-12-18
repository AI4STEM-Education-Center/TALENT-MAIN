"""Verify saved ranks and answer evidence without model inference, then score reviewed runs."""

import csv
import hashlib
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np
from pool import CLIPS, HERE, QUESTIONS, candidates, cases, context, prompt_for
from run import best, order, read

OUT = HERE / "results"


def collect(p):
    OUT.mkdir(exist_ok=True)
    for f in ("queries.npz", "pool.json", "runs.jsonl"):
        shutil.copyfile(p / f, OUT / f)
    saved = {}
    for folder in ["text", "visual"]:
        for f in sorted((p / folder).glob("*.json")):
            saved[str(f.relative_to(p))] = read(f)
    assert len(saved) == 49 + 25 + 124
    (OUT / "ranking.json").write_text(json.dumps(saved, indent=1, ensure_ascii=False))


def aggregate(rows, scope):
    for m in "ABCD":
        sub = [r for r in rows if r["method"] == m]
        pos = [r for r in sub if r["video"]]
        neg = [r for r in sub if not r["video"]]
        stats = {"group": scope, "method": m, "positive": len(pos)}
        for key in ["rank", "context_rank"]:
            stats[key + "_1"] = sum(r[key] == 1 for r in pos)
            stats[key + "_3"] = sum(r[key] is not None for r in pos)
        stats["correct_1"] = sum(r["correct_1"] for r in pos)
        stats["correct_3"] = sum(r["correct_3"] for r in pos)
        stats["controls"] = len(neg)
        for n in [1, 3]:
            stats[f"declined_{n}"] = sum(
                "INSUFFICIENT" in r["answer" + str(n)] for r in neg
            )
        stats["invalid_clip_number_1"] = sum(r["invalid_clip_number_1"] for r in pos)
        stats["p50_ms"], stats["p95_ms"] = [
            round(x, 1) for x in np.percentile([r["search_ms"] for r in sub], [50, 95])
        ]
        yield stats


def save(name, rows):
    with (OUT / name).open("w") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(rows)


def playback(lookup):
    """Vary playback padding without changing retrieval or re-running the reader."""
    pools = {r["id"]: r["pool"] for r in read(OUT / "pool.json")}
    for m in [*"ABCD", "before_rerank"]:
        for padding in [0, 5, 10]:
            ranks = []
            for q in QUESTIONS:
                if not q["video"]:
                    continue
                qid = q["id"]
                ids = pools[qid] if m == "before_rerank" else lookup[qid, m]["order"]
                raw = [CLIPS[j][:3] for j in ids[:3]]
                padded = [
                    (v, max(start - padding, lo), min(end + padding, hi))
                    for (v, start, end), (_, lo, hi, _) in zip(
                        raw, context(raw), strict=True
                    )
                ]
                rank = best(q, padded)
                if m != "before_rerank" and padding in [0, 10]:
                    assert rank == lookup[qid, m]["context_rank" if padding else "rank"]
                ranks.append(rank)
            yield {
                "method": m,
                "padding_seconds": padding,
                "positive": len(ranks),
                "hit_1": ranks.count(1),
                "hit_3": len(ranks) - ranks.count(None),
                "mrr_3": round(sum(1 / k for k in ranks if k) / len(ranks), 4),
            }


def check(p):
    assert len(CLIPS) == 49
    with (HERE / "judgments.csv").open() as f:
        grades = {r["id"]: r for r in csv.DictReader(f)}
    runs = [json.loads(line) for line in (OUT / "runs.jsonl").read_text().splitlines()]
    lookup = {(r["id"], r["method"]): r for r in runs}
    assert len(runs) == len(lookup) == 100 and len(grades) == 25
    result = []
    for row, q, e, recomputed in zip(
        cases(), QUESTIONS, read(OUT / "pool.json"), candidates(OUT), strict=True
    ):
        qid = row["id"]
        grade = grades[qid]
        assert qid == e["id"] == q["id"] == recomputed["id"]
        for key in ["base", "pool", "weights"]:
            assert json.loads(json.dumps(recomputed[key])) == e[key]
        assert 3 <= len(e["pool"]) <= 5
        for m in "ABCD":
            r = lookup[(qid, m)]
            ids, _ = order(p, row, e, m)
            assert r["order"] == ids
            assert np.isclose(
                r["search_ms"],
                e["query_ms"]
                + e["first_ms" if m == "A" else "hybrid_ms"]
                + r["rerank_ms"],
            )
            if m != "A":
                assert set(ids) == set(e["pool"])
            hits = [CLIPS[i][:3] for i in ids[:3]]
            shown = list(context(hits))
            assert r["selected"] == [list(c) for c in hits] and r["shown"] == [
                list(c[:3]) for c in shown
            ]
            assert r["rank"] == best(q, hits) and r["context_rank"] == best(q, shown)
            assert all(0 <= s < end and end - s <= 40 for _, s, end, _ in shown)
            checked = {
                **row,
                "method": m,
                "gold_question": q["question"],
                "gold_answer": q["answer"],
                "video": q["video"],
                "start": q["start"],
                "end": q["end"],
                "rank": r["rank"],
                "context_rank": r["context_rank"],
                "search_ms": round(r["search_ms"], 3),
            }
            for n, k in [(1, "miss_one"), (3, "miss_three")]:
                assert set(grade[k]) <= set("ABCD")
                prompt = prompt_for(q, shown[:n])
                assert (
                    r["prompt" + str(n)] == hashlib.sha256(prompt.encode()).hexdigest()
                )
                a = r["answer" + str(n)]
                checked["correct_" + str(n)] = int(m not in grade[k])
                checked["answer" + str(n)] = a.replace("\n", " ")
                checked["invalid_clip_number_" + str(n)] = int(
                    any(
                        int(i) > n
                        for i in re.findall(r"\bclip\s+(\d+)", a, re.IGNORECASE)
                    )
                )
                if not q["video"]:
                    assert ("INSUFFICIENT" in a) == bool(checked["correct_" + str(n)])
            checked["notes"] = grade["note"]
            for i, (v, s, end, _) in enumerate(shown, 1):
                checked[f"clip{i}"] = f"https://youtu.be/{v}?t={s}"
                checked[f"end{i}"] = end
            result.append(checked)
    summaries = list(aggregate(result, "all"))
    for surface in ["quiz", "study", "coach", "teacher"]:
        summaries.extend(
            aggregate([r for r in result if r["surface"] == surface], surface)
        )
    save("playback.csv", list(playback(lookup)))
    save("scores.csv", summaries)
    save("review.csv", result)
    print("Verified all 100 rankings and 200 evidence prompts.")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        collect(Path(sys.argv[1]))
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp)
        for name, record in read(OUT / "ranking.json").items():
            assert Path(name).parent in (Path("text"), Path("visual"))
            (p / name).parent.mkdir(exist_ok=True)
            (p / name).write_text(json.dumps(record))
        check(p)
