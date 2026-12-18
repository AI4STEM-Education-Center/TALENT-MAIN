"""Recompute retrieval, check all saved prompts, and aggregate manually reviewed answers."""

import csv
import hashlib
import json

import numpy as np
from compare import CLIPS, METHODS, QUESTIONS, ROOT, context, covers, prompt_for, rank


def verify(folder):
    rows = [
        json.loads(line) for line in (folder / "runs.jsonl").read_text().splitlines()
    ]
    assert len(rows) == len(QUESTIONS) * 4
    with np.load(folder / "vectors.npz") as bundle:
        vectors = dict(bundle)
    for k, n in [("q", len(QUESTIONS)), ("b", len(CLIPS)), ("c", len(CLIPS))]:
        assert vectors[k + "_v"].shape == (n, 1024)
        assert np.allclose(np.linalg.norm(vectors[k + "_v"], axis=1), 1)
        print(
            k,
            "seconds",
            vectors[k + "_elapsed"].sum(),
            "bytes",
            vectors[k + "_v"].nbytes,
            "tokens",
            vectors[k + "_tokens"].sum(),
        )
    assert np.all(vectors["c_frames"] >= 10)
    for (v, s, e, _), n in zip(CLIPS, vectors["c_samples"], strict=True):
        assert abs(n / 16000 - (e - s)) < 0.15
    for r, (q, m, order, picks) in zip(rows, rank(vectors), strict=True):
        assert (r["id"], r["method"]) == (q["id"], m)
        assert order == r["ranked_ids"] and r["hits"] == [list(p) for p in picks]
        shown = list(context(picks))
        assert r["shown"] == [list(c[:3]) for c in shown]
        assert (
            r["prompt_sha256"]
            == hashlib.sha256(prompt_for(q, shown).encode()).hexdigest()
        )
        for k, src in [("rank", picks), ("context_rank", shown)]:
            assert r[k] == next((i for i, h in enumerate(src, 1) if covers(q, h)), None)
        assert all(0 <= s < e and e - s <= 40 for _, s, e, _ in shown)
    return rows


def summarize(folder):
    rows = verify(folder)
    with (folder / "grades.csv").open() as f:
        grades = {r["id"]: r for r in csv.DictReader(f)}
    assert set(grades) == {q["id"] for q in QUESTIONS}
    results = []
    for q in QUESTIONS:
        for m in METHODS:
            row = next(r for r in rows if (r["id"], r["method"]) == (q["id"], m))
            assert grades[q["id"]][m] in ("0", "1")
            row["correct"] = int(grades[q["id"]][m])
            row["positive"] = bool(q["video"])
            row["set"] = "extra" if q["id"].startswith("X") else "original"
    with (folder / "review.csv").open("w") as f:
        out = csv.writer(f, lineterminator="\n")
        out.writerow(
            [
                "id",
                "set",
                "type",
                "question",
                "reference_answer",
                "video",
                "gold_start_s",
                "gold_end_s",
                "method",
                "raw_rank",
                "expanded_rank",
                "correct",
                "response",
                "review_notes",
            ]
        )
        for row in rows:
            q = next(q for q in QUESTIONS if q["id"] == row["id"])
            source = (
                "https://youtu.be/" + q["video"] + "?t=" + q["start"]
                if q["video"]
                else ""
            )
            out.writerow(
                [
                    q["id"],
                    row["set"],
                    q["kind"],
                    q["question"],
                    q["answer"],
                    source,
                    q["start"],
                    q["end"],
                    row["method"],
                    row["rank"],
                    row["context_rank"],
                    row["correct"],
                    row["answer"].replace("\n", " "),
                    grades[q["id"]]["notes"],
                ]
            )
    for group in ["all", "original", "extra"]:
        for m in METHODS:
            subset = [
                r for r in rows if r["method"] == m and group in ["all", r["set"]]
            ]
            positives = [r for r in subset if r["positive"]]
            neg = [r for r in subset if not r["positive"]]
            item = {"set": group, "method": m, "questions": len(positives)}
            for field in ["rank", "context_rank"]:
                item[field + "_first"] = sum(r[field] == 1 for r in positives)
                item[field + "_top3"] = sum(bool(r[field]) for r in positives)
            item["correct"] = sum(r["correct"] for r in positives)
            item["controls_declined"] = sum(r["correct"] for r in neg)
            item["controls"] = len(neg)
            results.append(item)
    with (folder / "scores.csv").open("w") as f:
        out = csv.DictWriter(f, fieldnames=results[0], lineterminator="\n")
        out.writeheader()
        out.writerows(results)


if __name__ == "__main__":
    summarize(ROOT / "results")
