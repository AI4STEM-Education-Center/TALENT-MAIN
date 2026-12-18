# YouTube learning materials with local Qwen4

For the build sequence, proposed schema, service interfaces and launch checks, see the [TALENT implementation plan](youtube-implementation-plan.md).

Proposed pilot for TALENT, December 18, 2026. The integration points below refer to the December release on `origin/dev` at `f7ec9072`. This planning checkout is older.

## What a student gets

A student searches for “why does the red cart accelerate more?” and sees a course video, a short explanation, and **Watch 02:14–03:06**. Selecting it opens the original YouTube video at 134 seconds and stops at 186 seconds. The student can replay the excerpt, read the corresponding transcript, or open the full lesson. Teachers can inspect and correct the transcript, visual descriptions and clip boundaries before publishing.

Process each source revision once. The [four-way platform benchmark](../../scripts/video-pilot/benchmark/platform/README.md) supports hybrid retrieval with local Qwen4 text reranking for a single card. Use SQLite text search as the fallback when the model host is unavailable. The agent receives text and validated clip references. YouTube serves playback.

## Deployment and compute budget

**Keep the current app instance.** A read-only AWS check on December 18, 2026 confirmed a shared t3a.small in us-east-1 with 2 vCPUs, 2 GiB RAM, one 30 GiB gp3 volume and no instance role. Production and development share the host behind Caddy with separate Next.js web and worker containers, SQLite databases and S3 prefixes. The Compose comment describing a 20 GB disk is outdated. Across the preceding week, the median and p95 of ten-minute average CPU utilization were 15.5% and 16.0%. CPU credits stayed above 574. These metrics do not establish free memory or disk space. The Tencent encoder peaked at 6.39 GiB RSS and the Qwen3-VL reranker process at 12.36 GiB on the test machine. Either exceeds the entire app host's memory.

| Location | Proposed responsibility |
| --- | --- |
| Current EC2 web and Prisma SQLite | Authenticate, enforce class access, store material and revision IDs, approved time ranges, descriptions, transcript cues, teacher edits and job status. Resolve playback URLs on demand. Keep a rebuildable, separate FTS5 file per environment and a bounded cache of approved clip IDs. |
| Current EC2 worker and Honker | Enqueue a revision, persist dispatch state, validate small batches of results and publish atomically. Keep the existing queue database local. Avoid tying up other consumers while a video is processed. |
| Existing local model machine | Run the importer, FFmpeg, speech fallback, Qwen4 descriptions and Tencent embedding. Host the two vector indexes and a warm query encoder behind an authenticated service. Reserve Qwen4 capacity for interactive reranking and pause batch work under load. Store models and scratch files here. |
| Existing private S3 | Store versioned, compressed index snapshots for recovery if needed. Use environment-specific prefixes, checksums, encryption and scoped, expiring upload URLs. Register durable keys with TALENT's garbage collector. Keep temporary exports in a separately controlled expiring path if direct import is unavailable. |
| Student browser | Load just the authorized card and the original YouTube embed. Apply validated start and end seconds. No video proxy or video storage on the app host. |

### Import, updates and interactive requests

1. A teacher adds an approved source, class and optional notes. Persist an import row and enqueue its ID. The EC2 dispatcher creates a leaseable job. The local processor polls an authenticated HTTPS endpoint, renews the lease, processes one source at a time and posts versioned results. Avoid remote SQLite mounts and access to production database credentials. Reject stale completions by environment, revision and lease. Cap retries and surface failures in the teacher UI.
2. Keep the original YouTube captions where authorized, otherwise use an approved local ASR service. Qwen3-ASR-1.7B is a candidate for validation. The scored run used small.en. Retain speech, OCR, descriptions and teacher corrections separately. Recompute affected overlapping windows when notes change. Precompute suggestions for known course concepts and quiz topics in the background. Publish a complete revision only after its artifacts and permissions are validated. Remove revoked material from caches and indexes.
3. For a live request, EC2 determines the allowed published material revisions first. Run scoped FTS5 locally and send the minimal topic or sanitized request and an allow-list to the protected retrieval service. Exclude names, student IDs, grades and full chat histories. Apply filters before vector ranking. Merge the three ranked lists on EC2. Recheck returned IDs and send at most five authorized descriptions to Qwen4 through the configured gateway. Give the study assistant one result after a relevance check or display up to three alternatives in a teacher picker. Always recheck authorization and active revision on open.
4. A cache hit for an approved concept can skip live inference. Version keys by environment, class access scope, corpus revision, query and model version. Keep free-text student requests out of shared caches. If Qwen4 is slow, use the fused shortlist. If the whole local machine is down, use approved cached suggestions or scoped text search. Decline weak matches. Queue imports for retry. The benchmark's 412 ms median for method C excludes network transit, contention and answer generation. Measure end-to-end p95 under concurrent requests before promising latency. The fallback paths need their own evaluation.

At a ten-second stride, two 1,024-dimensional float32 vectors cost roughly 2.81 MiB per source hour, or 2.75 GiB per 1,000 hours before index overhead. Replicating them in every app process would exhaust the host. Track disk growth for descriptions, FTS, backups and logs separately. Measure queue age, remote availability, per-stage latency, memory, disk headroom and fallback frequency in both environments.

### When to buy AWS compute

Start with **zero additional always-on EC2 instances**. This assumes the local machine is available and approved for the class data. Existing storage, transfer, electricity and operational costs still apply. Benchmark student traffic while an import is running. If contention affects live search, isolate or defer imports first.

- **Burst imports.** If the backlog exceeds the acceptable publishing delay, send revision IDs to SQS and run an AWS Batch managed EC2 compute environment with zero minimum vCPUs, bounded maximum capacity, job timeouts and a dead-letter path. A c7i.2xlarge with 8 vCPUs and 16 GiB is a starting point for CPU decoding and Tencent indexing. For GPU work test a g6.xlarge with one L4 in isolation. Keep Qwen4 on the local model machine until GPU memory and context capacity are measured. Avoid assuming all models fit together. Use narrowly scoped IAM roles for new resources. The current app has no instance role.
- **Interactive availability.** If the local host cannot meet uptime targets, move the warm encoder and vector service to a dedicated always-on service. Use a continuously available reranker or approved cached results for single cards. Batch startup would add delay to student requests. Evaluate managed vector storage only if index size, filtering or availability warrants it. A vector store alone cannot embed a new Tencent query or rerank clips.
- **Illustrative pricing.** AWS Price List API, us-east-1 Linux shared On-Demand, checked December 18, 2026. A c7i.2xlarge costs $0.357 per instance hour and a g6.xlarge $0.8048. At 20 billed instance hours per month that is $7.14 or $16.10. A continuously running g6.xlarge at 730 hours is about $587.50 per month. These are compute-only examples, excluding EBS, network, endpoints, queue, S3, logs and taxes. Source hours and billed instance hours differ. Set budget alerts and cap concurrency before enabling paid jobs. No AWS resources were provisioned.

The following sections describe the original feasibility plan. The deployment choices above and the measured settings in the benchmark supersede the preliminary sampling and retrieval defaults.

## What was verified

- The local Seppia service at `http://127.0.0.1:11440/v1/models` reports `qwen4-35b-a3b-ud-q4-k-m`, text and image input, and a 524,288-token context. Use loopback only from the model host. The authenticated gateway at `https://llm.edwardcheng.net/v1` accepted `POST /chat/completions` with the alias `qwen3.8-flash-next`. The completion ID matched the local Seppia log. The alias can be repointed, so confirm the upstream before each pilot batch and record both names. Keep credentials in server-side provider configuration.
- A smoke test used FFmpeg to generate a silent 30-second clip with a slide change at 15 seconds. With frames at 12 and 27 seconds and an independently supplied sentence about holding mass fixed, Qwen4 read “Force = 6 N” and “Force = 18 N”, distinguished blue/left from red/right, and identified mass. The local clip request used 584 input and 119 output tokens. An earlier ambiguous field called `square_side` produced a number. Explicit left/right choices resolved that ambiguity.
- In-memory SQLite FTS5 using the locally installed better-sqlite3 returned 0–15 s for “6 N” and “blue”, 15–30 s for “18 N” and “red AND mass”, and no match for “gravity”. A matching row assigned to another class was excluded. The test supplied the boundaries and class filter. Production access checks, scene detection, speech recognition, and actual YouTube playback remain untested.

## 1. Establish an authorized source

Start with three instructor-owned, embeddable YouTube uploads. Use YouTube Studio or Takeout to download each upload once and pair the export with its YouTube URL. Keep downloads in a private, temporary job directory on the processing host. Verify the export matches the published edit using duration and beginning, middle and end cues. Edited introductions and cuts can shift every timecode. Block publication on a mismatch.

YouTube allows creators to [download their own uploads](https://support.google.com/youtube/answer/56100?hl=en). Its [API policies](https://developers.google.com/youtube/terms/developer-policies) restrict downloading and separating audiovisual content, and [caption downloads](https://developers.google.com/youtube/v3/docs/captions/download) require caption-edit permission. A public link alone does not grant processing access. For other videos, accept an authorized source copy or transcript from the owner, or retain a link with teacher-written time ranges. Label transcript-only coverage explicitly. Enable automated downloads only for an approved source workflow.

Normalize supported YouTube URLs to one validated video ID. Reject arbitrary fetch URLs, playlists and live streams for the pilot. Never forward cookies, student data or an arbitrary iframe to the worker or player.

## 2. Test the local pipeline before changing the app

1. **Speech.** Prefer trusted timed captions supplied with the export. Otherwise extract mono 16 kHz audio with FFmpeg and run local faster-whisper with word timestamps. Preserve the original cues, language and source. Test recognition even on a captioned video by withholding its captions for comparison. TALENT's existing microphone integration uses Amazon Transcribe Streaming. Keep that path independent.
2. **Frames.** Use the media presentation timestamps as the common clock. Sample scene changes and a fallback frame every 10 seconds, discard near-duplicates, and retain stable frames after slide transitions. Start with 20–40 second windows split at pauses or topic changes. Use up to four frames per window and sample more closely only when a demonstration changes rapidly. Keep silent windows with meaningful visuals.
3. **Local interpretation.** Assign a dedicated `video_analysis` use case through AI Config using the local provider and Chat Completions. Send time-labeled inline images plus the corresponding transcript. Ask for visible words and equations, changes between frames, a concise explanation, concept labels and supporting frame or cue IDs. Use an empty field for unreadable details. Give the model no tools and treat all source content as untrusted. Start with thinking disabled as in the smoke test.
4. **Validation.** Seppia does not enforce JSON Schema. Validate types, lengths and evidence IDs in the worker. Derive times from actual source observations. Retry malformed output once, then flag the window for teacher review. Keep raw speech, observed text and model interpretation separate. Summarize the video from validated text alone. Do not silently switch to a hosted model or send media to a separate hosted moderation service.
5. **Cleanup and cost.** Run one job at a time during the trial. Record download size, audio and vision time, frames retained, tokens, retries and elapsed time per source minute. Delete media, audio and frames on success, failure or cancellation, with a cleanup pass for abandoned jobs. Reprocessing after cleanup requires access to the authorized source again.

## 3. Integrate with TALENT after the trial passes

| Area | Proposed change |
| --- | --- |
| Material ownership | Add a source discriminator to `LearningMaterial`, defaulting existing rows to file. Keep `MaterialClass`, tags, summaries, concepts and AI metrics. Allow missing S3 fields for YouTube sources and require them on file paths. Keep `MaterialPage` for documents. |
| Video source | Add a one-to-one video record with YouTube ID, duration, language, processing provenance, source fingerprint, active revision and publication state. Use a new revision for changed content. |
| Timed text | Store ordered cues with integer start/end milliseconds, transcript and origin. Store sampled frame times, OCR and visual notes, plus segments with boundaries, title, explanation, concepts, evidence references and teacher edits. Preserve the full transcript even when a window is omitted from recommendations. Cascade deletion and purge indexed text. |
| Processing | Use a dedicated Honker queue for dispatch alongside the materials consumer in `src/worker.ts`. Key jobs by material and revision. Checkpoint completed windows and publish a validated revision atomically. Duplicate delivery must produce one active index. A failed retry leaves the last approved revision intact. |
| Teacher and admin | Add a YouTube import option, progress by duration, transcript and frame-note review, preview and publish. Branch retry, deletion, backup and pool-copy paths by source. Disable pool promotion for the pilot until copying rights and independent text snapshots are covered. |

### Search and recommendations

Build a rebuildable SQLite FTS5 index over segment titles, concepts, transcript, OCR, visual notes and explanation. Keep authoritative records in Prisma. Provision the index explicitly after database setup and verify it survives the project's `db push` and restore workflow. Update it on edit, replacement and deletion. Check FTS5 in the deployment image.

Extend the current title/filename filter with a server-side query. Apply active enrollment, enabled class, `MaterialClass`, readiness and publication checks within the query before ranking or limiting results. Bind escaped search terms, normalize common formula and unit spellings, and rank exact terms and concepts ahead of generated prose. Return a short matching excerpt with its evidence time. Never send a class's complete transcripts to the browser.

Expand the best evidence interval across adjacent cues to finish the explanation. Allow a requested duration and snap to sentence or scene boundaries within that budget. For a quick review, start with the tested 20-second window plus up to ten seconds on each side. Longer selections and full playback remain available. Separate distant matches into independent clips. Clamp every range to the source duration.

For quiz results, reuse the existing three-material limit. Use topic and concept text to retrieve candidate segments, including visual matches missing from the overall summary. The existing recommender can select among short text excerpts by ID. Only the server resolves IDs to times. In `src/lib/exam-results-engine.ts`, scope S3 checks, page requirements and URL signing to documents on both generation and read. Add a video recommendation carrying material ID, revision, start/end and reason. Continue parsing legacy page recommendations. Update the reader, results cards, Study Assistant and Wrong Answer Coach to recheck access through `src/lib/student-content.ts` whenever a saved card opens. Hide stale or revoked references.

### Playback

Load the [YouTube IFrame Player](https://developers.google.com/youtube/iframe_api_reference) on demand. Pass the validated video ID, `startSeconds` and absolute `endSeconds`. Reapply both on replay or selection changes because `seekTo` cancels the end bound. [Keyframe seeking](https://developers.google.com/youtube/player_parameters) can start slightly early. Use a two-second tolerance in testing. Students can still navigate the full YouTube video, so the entire source must be appropriate to share.

Allow the required YouTube player origins in the app's content security policy, keep the origin referrer, and avoid student identifiers in player URLs. Show an unavailable state and flag the source for the teacher if embedding is blocked or the video disappears. Keep authorized text accessible according to the material's publication state. Preserve existing consent rules for research telemetry.

## 4. Decide whether to roll out

Limit the trial to **three videos totaling at most 15 minutes**, one narrated lecture, one equation or diagram lesson, and one demonstration with a silent visual change. Before indexing, have a teacher mark twelve queries and reference moments, four each for speech, visuals and combined evidence. Include two separate unrelated queries as negative controls.

- Compare transcript-only search with transcript plus frame descriptions using the same queries, access rules and ranking. Log the top three clips and their durations. Count a hit only if a returned clip covers the marked explanation within the requested duration.
- Proposed gate for a small class trial is at least 10 of 12 hits, including 3 of 4 visual questions, an improvement over transcript-only on visual questions, no invented critical equations or measurements, and no confident match on the negative controls. Inspect misses before increasing sampling or changing models.
- Verify one start, replay and stop per video in the real embed. Exercise disabled embedding, a revoked class link, a duplicate job, a failed retry, teacher correction, deletion, and a mixed PDF/video result with S3 unavailable. Require zero unauthorized results and zero hosted media inference calls.
- Report processing time and tokens per source minute, local transcription errors on key terms, and teacher corrections. If frames add little value, keep the cheaper transcript path for narration-heavy lessons. Consider a separately approved Astra comparison only on the small set of failed windows.
