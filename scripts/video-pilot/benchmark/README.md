# Tencent WeMM retrieval benchmark

December 18, 2026 · Three English physics lessons · 8 min 33 s · Local inference

**Recommendation.** Start with text embeddings of timed descriptions when the agent must read only text. Direct audio and video search is worth testing for long, visually rich collections. In this small test it gained one first-place match with context and tied text embeddings on requested answers. Combined retrieval helped narrow down short moments but did not consistently produce better answers. Keep time-aligned captions and visual observations available during ingestion so omissions in a generated description can be corrected.

## Results

Counts below use the 21 answerable questions. All methods declined all four unrelated questions. The controls test the answering model's decision to abstain. Dense search always returns candidates.

| Search method | First 20 s hit | Top 3 at 20 s | First with context | Top 3 with context | Correct answers | Original 12 | New 9 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A · SQLite FTS5 BM25 | 11 | 15 | 14 | 20 | 17 | 11 | 6 |
| B · WeMM text embeddings | 10 | 16 | 16 | 21 | 18 | 11 | 7 |
| C · WeMM video with soundtrack | 12 | 17 | 17 | 21 | 18 | 12 | 6 |
| D · Equal-weight fusion of A, B and C | 11 | 18 | 15 | 20 | 16 | 11 | 5 |

Each hit must contain the entire marked interval in the correct video. The first two columns measure the raw index. The next two measure the windows actually shown to Qwen4, expanded by up to ten seconds on each side. S4 spans 99–112 seconds and crosses two indexing boundaries. No single raw window can contain it, so at most 20 of 21 raw hits are possible. One question changes the overall rate by 4.8 percentage points. These questions were written and graded by the same assistant and reuse three videos. The nine new prompts are separate from the old key, but they do not test generalization to new lessons.

### Answer review

The answer key was frozen before the scored runs. Credit requires all requested details, allowing equivalent wording. I checked extra source frames, reviewed every response and retained the unedited answers. The score measures the requested facts. Citation quality and extra claims are not graded. The review records the following caveats.

- **Race car, V3.** B, C and D put the correct arrows in the first clip. A ranked it second. All four answered correctly. Using shorter indexing windows also helped the lexical baseline compared with the earlier pilot.
- **Slide error, M4.** At [4:22](https://youtu.be/0efXaBr_JcU?t=262) the printed result is 25 kg. Dividing 200 N by 0.8 m/s² gives **250 kg**. D found the clip but Qwen endorsed the erroneous calculation. B returned both requested values but also called 200 N a mass. It is a force. Likewise A correctly named the white circles in V2 but wrongly placed them on the turntable. Deducting those two extra factual errors would lower A and B to 16 and 17.
- **Information loss, X1 and X3.** The visible light sequence includes more than red, green and blue. The hand-shadow example explicitly mentions a flashlight. All four runs inherited an incomplete color description and a missing light source. X1 was graded strictly against the multicolor reference. Accepting RGB alone would add one to every score.
- **Retrieval versus answering, X5.** Both vector methods retrieved a passage covering “CONSERVED”. Only B answered correctly. Qwen abstained for C even though its third clip covered the reference. On X6, D mixed up two reversals. The final one starts at −L.
- **Question wording.** V1 asks for views after the hand X-ray. The toy in V4 is called both a car and a train. Its number and key are what count. X8 uses “thrust” loosely. The slide calls the 14,300 N value the resultant force.

## Implementation

- The sources were the same [NIBIB](https://youtu.be/hTz_rGP4v9Y), [MITK12Videos](https://youtu.be/iaauRiRX4do) and [FuseSchool](https://youtu.be/0efXaBr_JcU) Creative Commons uploads. yt-dlp downloaded 360p MP4 format 18. See the parent pilot for attribution and the existing 52 ten-second descriptions, generated from YouTube captions and earlier visual observations sampled at one frame per two seconds.
- All methods used identical 20-second candidates with a ten-second stride, shortened at the source end. There were 49 candidates. A indexed the description text with Porter stemming using the pilot's stop-word list. B used that same text as input to [Tencent WeMM-Embedding-Omni-0.9B](https://huggingface.co/tencent/WeMM-Embedding-Omni-0.9B/tree/027287f57de3d701f73361bfd35a141c997ebd81). C embedded the corresponding video at one frame per second (320 × 192 RGB) and the original mono 16 kHz waveform together. The processor produced both video and audio tensors. No captions, descriptions, titles or gold facts were embedded for C.
- The question text was embedded once. B and C used exact cosine similarity with 1,024 normalized features. D summed 1/(10 + one-based rank) across all three lists. A missing keyword match contributed zero. Every method suppressed candidates starting within 20 seconds of an earlier pick on the same video and kept up to three. No relevance threshold was fitted to the test.
- After retrieval, all methods used the same stored descriptions and local Qwen4-35B-A3B UD-Q4_K_M with thinking disabled, temperature zero and a 200-token answer limit. The model received only a question, candidate times and the corresponding description text. It did not see the gold answer or media. The 100 trials used 89 unique prompts, with exact prompt reuse across methods. C measures whether the media vectors can locate useful moments. It still needs textual evidence to answer. This trial does not establish that descriptions can be eliminated.
- The current 20-second retrieval followed by context expansion differs from the previous pilot's 40-second index. Scores across those runs are not directly comparable.

## Local resource use

Tencent ran on an Intel Core Ultra 9 285HX with 12 CPU threads, FP32 model parameters and the PyTorch SDPA path. Qwen4 remained resident on the RTX 4090. WeMM allocated no GPU memory. Its peak process RSS was 6.39 GiB. The checkpoint was the official BF16 release converted to FP32 at load. These are CPU timings, with one sample per input.

| Work | Time | Stored numeric vectors |
| --- | ---: | ---: |
| Encode 49 description windows | 32.04 s | 196 KiB |
| Encode 49 video and audio windows | 175.07 s | 196 KiB |
| Embed 25 questions, shared across B, C and D | 3.22 s | 100 KiB for replay |

Indexing times exclude writing the descriptions, model startup, downloads and Qwen answering. The encoder took 223 s wall time including startup, both indexes, query embeddings and decoding. FFmpeg decoding took 1.66 s. Overlap caused 973 frame inputs from 513 distinct sampling times. The vector sizes assume float32 and exclude metadata. A serialized in-memory SQLite FTS database including description text occupied 120 KiB. D combines both vector indexes and the lexical index.

## Audit and rerun

- [Original reference key](../gold.csv) and [additional reference key](extra.csv) specify the expected answer and time range. The encoder checks both SHA-256 digests.
- [Review spreadsheet](results/review.csv) pairs each answer with its key, source link, grade and caveats. [Scores](results/scores.csv) break out original and additional questions. [Grades](results/grades.csv) are the manual judgments.
- [Raw runs](results/runs.jsonl) include ordered zero-based window IDs, selected ranges, expanded evidence ranges, exact responses, tokens and prompt hashes. IDs follow the deterministic order in encode.windows. [Vectors](results/vectors.npz) include timings, frame and audio counts. Recompute every ranking and check the stored prompt digests from the parent video-pilot directory with `uv run python benchmark/score.py`. This requires no network or model.
- To repeat inference, use a new private scratch directory and the same local Qwen endpoint from the parent pilot. The separate locked runtime isolates CPU PyTorch. The encoder loads the pinned checkpoint's Python implementation. Use a clean directory per run because completed per-window files are checkpoints.

```bash
work=$(mktemp -d)
uv run yt-dlp --ignore-config --js-runtimes node --no-playlist --match-filters 'license^=Creative Commons & playable_in_embed' -f 18 -o "$work/%(id)s.%(ext)s" hTz_rGP4v9Y iaauRiRX4do 0efXaBr_JcU
uv run --project benchmark/runtime --locked python benchmark/encode.py "$work"
uv run python benchmark/compare.py "$work"
```

Review new model answers independently before assigning grades. Preserve the existing scored run for comparison. Delete temporary media after evaluation.
