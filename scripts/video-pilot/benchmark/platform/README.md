# Finding the right YouTube moment in TALENT

December 18, 2026 · Offline experiment · 3 physics videos · 49 indexed windows · 25 requests

**Use hybrid retrieval and local Qwen4 text reranking for a single recommendation.** It put the full reference moment in the first playable clip for 20 of 21 requests. For a picker with three options, the hybrid shortlist already covered all 21 before reranking. Keep a second option available to teachers looking for a precise visual. This small test supports a pilot, with a larger class library needed to establish the advantage.

## What a learner or teacher would see

The same 21 requests have a known moment in the videos. A hit requires one returned interval in the right video to contain the entire reference interval. The primary measure uses up to ten extra seconds on either side of the selected 20-second window, capped at the source boundaries. Playback is simulated with time bounds. No production cards were created.

| Search approach | First playable hit | Any of three | Mean reciprocal rank at 3 | Median search | p95 search |
| --- | ---: | ---: | ---: | ---: | ---: |
| A · Tencent audio and video vectors | 15/21 | 19/21 | 0.810 | 131 ms | 145 ms |
| B · Hybrid + Qwen3-VL reranking | 18/21 | 21/21 | 0.929 | 11.23 s | 11.80 s |
| C · Hybrid + Qwen4 text reranking | **20/21** | 21/21 | **0.976** | 412 ms | 465 ms |
| D · Hybrid + curriculum tags | 16/21 | 21/21 | 0.873 | 131 ms | 145 ms |

Mean reciprocal rank gives credit of 1, 1/2 or 1/3 for the first hit and zero for a miss. The four letters refer to this experiment only. The [earlier index comparison](../README.md) used different queries and method labels.

### How much do playback boundaries matter?

| Maximum playback length | Tencent | Hybrid + vision | Hybrid + Qwen4 | Hybrid + tags | Hybrid before reranking |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 s | 10 | 11 | 12 | 8 | 8 |
| 30 s | 14 | 17 | 19 | 14 | 14 |
| 40 s | 15 | 18 | 20 | 16 | 16 |

These are first hits out of 21 with identical rankings. Expanding by five seconds per side recovered seven first hits for C. Going to ten seconds recovered one more. S4 spans 99–112 seconds and cannot fit any raw window on the ten-second grid. The 30-second result is a post-run sensitivity check. The reader was evaluated only with the 40-second setting.

With the same playback context, Qwen4 promoted five relevant moments to first place and displaced one relative to the original hybrid order. Concept weighting changed some lower ranks but gave no net first-hit gain. No separate reader runs were made for the original hybrid order.

## Platform scenarios

The [25 requests](cases.csv) model the study assistant's single material card, conversational tutoring, a post-quiz review with up to three suggestions, and a proposed teacher or admin clip picker. All three videos were treated as approved materials for one class. Quiz requests contain synthetic topic and score summaries. These are offline simulations without student records, production routing or permission checks. Multiple suggestions can come from the same video.

| First playable hit | Tencent | Hybrid + vision | Hybrid + Qwen4 | Hybrid + tags |
| --- | ---: | ---: | ---: | ---: |
| Study and replay | 3/6 | 5/6 | 6/6 | 4/6 |
| Coaching | 3/5 | 4/5 | 5/5 | 4/5 |
| Quiz review | 4/5 | 5/5 | 5/5 | 4/5 |
| Teacher material selection | 5/5 | 4/5 | 4/5 | 4/5 |

- **Replay.** A learner remembered the marks around the demonstrator's shoes. Qwen4 picked [30–70 seconds](https://youtu.be/iaauRiRX4do?t=30), including the circles at 41–44 seconds. The first Tencent and vision results ended before they appeared.
- **Quiz review.** A learner needed the spacecraft substitution in Newton's second law. All hybrid methods included [197–201 seconds](https://youtu.be/0efXaBr_JcU?t=197) first. Tencent's first clip ended at 190 seconds.
- **Teacher selection.** A teacher requested the word CONSERVED before the wheel flip. Qwen4 chose an earlier discussion and placed [the overlay at 86–88 seconds](https://youtu.be/iaauRiRX4do?t=86) second. Tencent and curriculum tags placed it first. This was C's only first-place miss.

## Can the agent answer from the text?

After ranking, a separate Qwen4 call received the original gold **question** and only the retrieved text with time bounds. The reference answer stayed with the evaluator. This checks what the agent can learn from descriptions, independently of whether playback reaches the correct moment.

| Method | Correct with first clip | Correct with three clips | Out-of-range clip number with one clip |
| --- | ---: | ---: | ---: |
| A | 15/21 | 17/21 | 6/21 |
| B | 17/21 | 17/21 | 7/21 |
| C | 18/21 | 16/21 | 8/21 |
| D | 16/21 | 18/21 | 7/21 |

All methods returned candidates for all four unrelated requests. The reader declined all four with either evidence budget. A card picker that always displays the highest-scoring clip would make four irrelevant suggestions. Test a separate relevance decision before auto-publishing suggestions.

- Every method reached the rainbow and flashlight examples. The descriptions reduced the rainbow to RGB and omitted the flashlight. Both answers failed across all methods. Preserve time-aligned speech and visual evidence for correction by teachers and targeted frame review.
- For M4 the slide prints 25 kg while 200 ÷ 0.8 gives 250 kg. All first-clip answers identified the error. Given three clips, the reader endorsed the incorrect calculation for B and C. Offer alternatives separately and ground explanations in one selected clip by default.
- Bind the approved video ID and YouTube start and end times in application code. The reader sometimes cited “Clip 2” or “Clip 3” with one input. The citation count flags explicit out-of-range numbers only. It does not verify every claim or citation.

The evaluator manually graded requested facts, accepting equivalent wording. Missing details, incorrect answers and abstentions on positives failed. Additional statements and citation accuracy are separate from the fact score. For example D gave the right sign at an earlier wheel flip on X6. See the [review sheet](results/review.csv) and [grading notes](judgments.csv). The 100 rankings produced 200 answer evaluations using 133 distinct prompts, with exact-prompt caching.

## Experimental controls

- The three [original YouTube sources and credits](../../README.md) were downloaded again with yt-dlp. File hashes matched. The [original key](../../gold.csv) and [additional key](../extra.csv) retain all questions, answers and intervals. The new search requests map one-to-one to their IDs. Only the concept name and request text go into retrieval. The replay verifies the hashes of both keys and the requests.
- Reused the [49 Tencent vector pairs](../results/vectors.npz) and [timed descriptions](../../results/descriptions.jsonl). The media vectors encode one frame per second with audio. The original text uses faster-whisper small.en and Qwen4 observations sampled every two seconds. No new caption, ASR, denser description or on-demand generation experiment was run. A can retrieve without descriptions. B, C and D use descriptions during search. All four reader tests use the same precomputed text.
- A ranks video-with-audio vectors by cosine similarity to the Tencent text query. For B–D, each of SQLite FTS5 BM25, Tencent description vectors and Tencent media vectors contributes its top ten. Sum 1/(10 + one-based rank) for each appearance. Suppress same-video starts less than 20 seconds apart in both A and hybrid. Keep up to five hybrid candidates, four for X5, for 124 query and clip pairs. Expanded playback can overlap.
- B scores each description and a 2×2 montage of four ordered frames sampled at the midpoint of each quarter of the interval. The official Qwen3-VL-Reranker-2B template gives a yes-minus-no logit. C has local Qwen4-35B-A3B UD-Q4_K_M order all candidate descriptions in one call. D adds 0.10 to the fusion score for an exact match to a precomputed tag. Qwen4 assigned up to three tags per window from 37 concepts in 9.13 seconds. The vocabulary includes the test concepts and distractors. Tags were assigned without the requests. No human-curated links were tested.
- Search estimates sum the measured shared query encoding, in-memory retrieval and reranking times. The percentiles cover 25 queries per method, one sample each. WeMM and Qwen3-VL ran CPU FP32 on 12 and 16 threads respectively. Qwen4 ran on the local RTX 4090. B scored candidates sequentially. Timings exclude downloads, startup, indexing, montage preparation, storage reads, final answering and UI work. Hardware and serving choices differ. These figures do not predict production latency.
- The requests and grades are self-authored against three short English lessons totaling 8 min 33 s. One case changes the overall rate by 4.8 percentage points. The same cases informed the vocabulary. There is no independent holdout or large set of confusable lessons. Validate on unseen classes with repeated topics, real teacher wording, and unrelated requests before automatic assignment.

## Reproduction

Run from the video-pilot directory. The offline audit reconstructs the shortlist and ordering, verifies the evidence bounds and prompt digests, and rebuilds [scores](results/scores.csv), [playback sensitivity](results/playback.csv) and the review sheet from [raw answers](results/runs.jsonl), [query vectors](results/queries.npz), [candidate scores](results/pool.json), [reranker outputs](results/ranking.json) and the manual decisions.

```bash
uv run python benchmark/platform/audit.py
```

For fresh inference, use a new work directory and the local Qwen server configured in the parent pilot. The following commands use the saved document vectors and descriptions. The Tencent checkpoint loads custom Python code. Run the longer jobs in a named tmux session.

```bash
work=$(mktemp -d)
uv run yt-dlp --ignore-config --js-runtimes node --no-playlist --match-filters 'license^=Creative Commons & playable_in_embed' -f 18 -o "$work/%(id)s.%(ext)s" hTz_rGP4v9Y iaauRiRX4do 0efXaBr_JcU
uv run --project benchmark/runtime --locked hf download tencent/WeMM-Embedding-Omni-0.9B --revision 027287f57de3d701f73361bfd35a141c997ebd81 --local-dir "$work/model"
uv run --project benchmark/runtime --locked hf download Qwen/Qwen3-VL-Reranker-2B --revision 4bd860ac4f15ad1897a214615cccc700f8f71818 --local-dir "$work/ranker"
uv run --project benchmark/runtime --locked python benchmark/platform/embed.py "$work"
uv run python benchmark/platform/pool.py "$work"
uv run python benchmark/platform/text_rank.py "$work"
uv run --project benchmark/runtime --locked python benchmark/platform/visual.py "$work"
uv run python benchmark/platform/run.py "$work"
```

Review new responses in the work directory before assigning grades. In a separate copy, update the judgments and run `uv run python benchmark/platform/audit.py "$work"` to replace the saved run. Remove temporary videos and model files when finished.
