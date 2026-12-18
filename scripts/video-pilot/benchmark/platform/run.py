"""Resolve the four search orders. Gold questions are used only for a follow-up evidence check."""

import hashlib
import json
import sys
import time
from pathlib import Path

from pool import CLIPS, QUESTIONS, ask, cases, context, covers, prompt_for


def read(path):
    return json.loads(path.read_text())


def order(p, case, pool, method):
    base = pool["pool"]
    qid = pool["id"]
    if method == "A":
        return pool["base"], 0.0
    if method == "B":
        files = [p / "visual" / f"{qid}-{j}.json" for j in base]
        if not all(f.exists() for f in files):
            return None
        outputs = [read(f) for f in files]
        assert all(
            r["id"] == qid and r["j"] == j for j, r in zip(base, outputs, strict=True)
        )
        return [r["j"] for r in sorted(outputs, key=lambda r: -r["logit"])], sum(
            r["ms"] for r in outputs
        )
    if method == "C":
        out = read(p / "text" / (qid + ".json"))
        assert sorted(out["indices"]) == list(range(len(base)))
        return [base[i] for i in out["indices"]], out["ms"]
    assert method == "D"
    links = {j: read(p / "text" / f"tags{j}.json")["labels"] for j in base}
    start = time.perf_counter()
    result = sorted(
        base,
        key=lambda j: -(pool["weights"][str(j)] + 0.10 * (case["concept"] in links[j])),
    )
    return result, (time.perf_counter() - start) * 1000


def ask_cached(p, prompt):
    sha = hashlib.sha256(prompt.encode()).hexdigest()
    cache = p / "answer" / (sha + ".json")
    if not cache.exists():
        value = ask(prompt, 200)
        if value[-1] != "stop":
            raise RuntimeError(value)
        cache.write_text(json.dumps(value, ensure_ascii=False))
    return sha, read(cache)[0]


def best(q, hits):
    return next((k for k, h in enumerate(hits, 1) if covers(q, h)), None)


def run(p):
    (p / "answer").mkdir(exist_ok=True)
    pool = read(p / "pool.json")
    rows = []
    for c, e, q in zip(cases(), pool, QUESTIONS, strict=True):
        assert c["id"] == e["id"] == q["id"]
        for m in "ABCD":
            scores = order(p, c, e, m)
            if not scores:
                continue
            indices, ms = scores
            hits = [CLIPS[i][:3] for i in indices[:3]]
            shown = list(context(hits))
            r = {
                "id": c["id"],
                "method": m,
                "order": indices,
                "rank": best(q, hits),
                "context_rank": best(q, shown),
                "selected": hits,
                "shown": [h[:3] for h in shown],
                "rerank_ms": ms,
                "search_ms": e["query_ms"]
                + (e["first_ms"] if m == "A" else e["hybrid_ms"])
                + ms,
            }
            for n in [1, 3]:
                sha, a = ask_cached(p, prompt_for(q, shown[:n]))
                r["prompt" + str(n)] = sha
                r["answer" + str(n)] = a
            rows.append(r)
            print(c["id"], m, r["rank"], r["context_rank"], flush=True)
    file = "runs.jsonl" if len(rows) == len(QUESTIONS) * 4 else "partial.jsonl"
    (p / file).write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
    )


if __name__ == "__main__":
    run(Path(sys.argv[1]))
