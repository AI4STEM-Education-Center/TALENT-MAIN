# Local video retrieval pilot

Run on December 18, 2026 with Seppia serving Qwen4-35B-A3B UD-Q4_K_M. The main finding is that frame notes helped Qwen answer visual questions. Combining all the notes with the transcript in a single full-text index also introduced irrelevant matches. Keep transcript and visual search separately rankable, retrieve multiple candidates, and include the end of a worked example before offering a clip.

## Sources and cost

All three public uploads reported Creative Commons Attribution and embedding enabled in yt-dlp. YouTube oEmbed returned all three titles. The text records are machine transcriptions and derived visual observations, with timestamps relative to the original uploads. Follow the linked originals for creator credits and third-party material.

| Creator and original | Runtime | Frames | Local ASR | Qwen indexing | Input / output tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| [NIBIB · How Do X-rays Work?](https://www.youtube.com/watch?v=hTz_rGP4v9Y) | 1:29 | 45 | 4.63 s | 20.38 s | 12,387 / 1,294 |
| [MITK12Videos · Spinning Bike Wheel and Conservation of Angular Momentum](https://www.youtube.com/watch?v=iaauRiRX4do) | 2:17 | 69 | 8.72 s | 30.52 s | 19,142 / 1,821 |
| [FuseSchool · Newton's Second Law](https://www.youtube.com/watch?v=0efXaBr_JcU) | 4:47 | 144 | 16.56 s | 61.93 s | 39,810 / 4,084 |

The 20.6 MB download produced 52 ten-second records from 512.79 seconds of video. Local ASR and vision calls took 142.74 seconds summed, about 16.7 seconds and 9,190 local Qwen tokens per source minute. Timings exclude downloads, model setup, frame extraction, database writes and question answering. No hosted model processed media or answered the test questions. The evaluator used another 78,255 local tokens across 56 requests. Search itself used only SQLite.

## Method

I inspected time-stamped contact sheets, individual frames and the local transcript. I then froze 12 questions, their reference intervals and answers, and two unrelated controls in gold.csv before generating any Qwen notes. No gold answers, types, video IDs or reference times were included in the model prompts. The evaluator supplied the question and up to three retrieved passages with their candidate time bounds. This is a small self-authored feasibility test. It has no independent grading or held-out set.

FFmpeg decoded 360p format 18 and extracted mono 16 kHz audio. CPU faster-whisper small.en INT8 supplied word times. Fixed two-second sampling made the experiment repeatable. Qwen saw up to five ordered frames per call with the corresponding speech and generated plain text. SQLite FTS5 with Porter stemming and BM25 searched speech alone or speech plus notes. Both used 40-second windows every ten seconds, capped at the end of the source. Selected starts in a video had to differ by at least 20 seconds. The follow-up added ten seconds to the end of each retrieved window, keeping its rank and start unchanged.

A retrieval hit requires the same video and complete coverage of the reference interval. I graded answer content by hand against the key, counting missing parts, incorrect answers and abstentions on positive questions as misses. Clip coverage and answer correctness are independent. A transcript can retrieve the right section but omit the visual evidence. Additional prose and the accuracy of every generated frame description were not scored.

| Run | First hit | Top three | Speech answers | Visual answers | Mixed answers | Total correct | Controls declined |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Transcript | 9/12 | 11/12 | 4/4 | 0/4 | 1/4 | 5/12 | 2/2 |
| Transcript and frames | 8/12 | 11/12 | 4/4 | 4/4 | 3/4 | 11/12 | 2/2 |
| Transcript with extra context | 11/12 | 12/12 | 4/4 | 0/4 | 2/4 | 6/12 | 2/2 |
| Transcript and frames with extra context | 10/12 | 12/12 | 4/4 | 4/4 | 4/4 | 12/12 | 2/2 |

- S1–S4 and M1 passed in every run. V1–V4 and M2 required frame notes. M3 passed with frame notes and in the longer transcript condition, where Qwen inferred 6.56 N from speech without evidence that the value appeared on screen. Counting only supported answers lowers the longer transcript score to 5/12.
- M4 failed initially. The retrieved clip ended at 4:20. At [4:22](https://youtu.be/0efXaBr_JcU?t=262) the slide prints 25 kg for 200 N divided by 0.8 m/s². With extra context and frames Qwen reported the printed error and the correct 250 kg. With speech alone it assigned the preceding toy car's 800 g to this problem. Treat the extension as an exploratory fix on these same items.
- V3 exposed a ranking regression. Two X-ray clips outranked the race car with frame notes. The third clip supplied both arrow colors and directions. The original pilot criterion of improved visual retrieval remains unmet, despite the answer improvement. The laser control also retrieved irrelevant passages before Qwen abstained. Add a confidence check for search-only results.
- The raw ASR includes a spurious website at the end of NIBIB. Frame notes sometimes vary the object's name between toy train and car. Treat generated text as evidence for review. This offline experiment did not exercise an actual YouTube player, TALENT permissions, production queues, or PDF integration.

## Reproduction

Run from this directory with uv, FFmpeg, Node for yt-dlp and the same local model listening on loopback port 11440. Use a fresh database per experiment. Existing rows are checkpoints. The full database in results is local only. The portable exports retain the segment text, raw responses, candidate ranges, reference ranks, timing and tokens.

```bash
uv sync --locked
work=$(mktemp -d)
uv run python prepare.py "$work"
uv run python analyze.py "$work" "$work/pilot.sqlite"
uv run python evaluate.py "$work/pilot.sqlite"
uv run python export.py "$work/pilot.sqlite"
```

Keep the database and exported text. Remove the temporary MP4s, JPEGs and transcription intermediates after review. Re-score new answers against gold.csv manually. The export check verifies the database, rankings, time ranges and completion status.

## Follow-up with descriptions as the only searchable evidence

The original enhanced test searched transcript plus frame notes. For this separate test, yt-dlp retrieved regular English captions for NIBIB and automatic English captions for MIT and FuseSchool. Qwen4 combined the overlapping captions with the previously saved visual notes for every ten-second interval. Those notes had already seen Whisper output and frames sampled every two seconds. This test isolates the query path. It does not isolate the impact of switching transcript providers or benchmark denser sampling.

The new database contains only 52 descriptions, video IDs, time bounds and derived indexes. Neither retrieval nor answering reads a transcript, audio or frames. The same questions and 40-second retrieval windows produced 10 correct answers out of 12. The 10-second extension produced 11 correct answers, with both control questions declined. S1–S4, V1, V2, V4 and M1–M3 passed in both conditions. M4 required the extension to see the incorrect 25 kg printed answer. V3 failed in both conditions even though the descriptions for 210–230 seconds contained the exact green and purple force arrows. The first fully covering window was seventh in the raw BM25 ranking. Assess semantic retrieval before generating more descriptions of that scene.

For reproduction use the existing segments.jsonl under results and a fresh destination. The source column named visual contains the original observations. The separate database indexes only the new description body. The answer limit was 300 tokens for this follow-up.

```bash
work=$(mktemp -d)
uv run yt-dlp --ignore-config --js-runtimes node --skip-download --write-subs --write-auto-subs --sub-langs en --sub-format vtt -o "$work/%(id)s.%(ext)s" hTz_rGP4v9Y iaauRiRX4do 0efXaBr_JcU
uv run python descriptions.py "$work" "$work/descriptions.sqlite"
uv run python descriptions.py "$work/descriptions.sqlite" > "$work/answers.jsonl"
```

The local Qwen3-ASR 1.7B service listed the model via its authenticated status API. No ASR request was made for this run. Multimodal embeddings were not tested.
