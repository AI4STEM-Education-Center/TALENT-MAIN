# Implementing YouTube learning materials in TALENT

**Status** · Proposed implementation, December 18, 2026. No production rollout or infrastructure change. Code references use release v0.0.35 on `origin/dev` at `f7ec9072`. This planning checkout predates that release. Recheck these touchpoints on the target branch before implementation.

## Decision in brief

Treat a YouTube lesson as a learning material. Treat a clip as a time range within an approved version of that material. A teacher can publish a useful clip by hand on day one. Automated processing later makes the whole lesson searchable and suggests additional moments as teachers add topics, notes and quiz material.

1. **Keep TALENT in charge of access and playback.** The existing AWS host stores the text, ownership, class links, approval history and clip times. The browser plays the original YouTube embed.
2. **Process each approved source in the background.** Use the local AI machine to extract speech, describe frames and build two search indexes. Keep enough text to support keyword search and grounded explanations even if that machine is offline.
3. **Search three ways and choose one clip.** Combine keywords, description embeddings and audiovisual embeddings. Use local Qwen4 to choose the most relevant candidate from descriptions. No raw media needs to enter a student chat.
4. **Ship in stages.** Start with a class-scoped manual clip and player. Add the processing service and staff search. Enable automated student recommendations after independent evaluation and outage tests.

### Why this design

The [platform benchmark](../../scripts/video-pilot/benchmark/platform/README.md) used the same three English physics lessons, 21 reference intervals and four unrelated requests. Hybrid retrieval followed by Qwen4 text reranking placed the full interval first in 20/21 cases with up to 40 seconds of playback. The same ranking hit 19/21 at 30 seconds and 12/21 at 20 seconds. The hybrid shortlist already covered 21/21 in three results before reranking.

Prioritize first-result quality for a study card and variety for a staff picker. Precompute descriptions throughout the lesson because the winning search uses them before the final selection. Save query-specific frame analysis for ambiguous results or corrections. Generating descriptions only after retrieval remains an experiment. The reader answered 18/21 correctly from the first clip and 16/21 when given three. Explain one selected clip at a time.

All methods offered candidates on every unrelated request. Only the downstream reader declined them. A high rank alone is insufficient evidence for a recommendation. The small, self-authored evaluation measures feasibility. It cannot establish performance on a full course or the live network.

**Implementation order** · [Delivery checklist](#6-delivery-sequence-and-acceptance-checks) · [Launch criteria and rollback](#7-validation-and-launch-decision)

## 1. User workflows

### Teacher or authorized administrator

- In **Class → Materials → Add YouTube**, paste a link, choose a material topic and enter a title or learning objective. Confirm the uploader, duration, playback availability and which classes will see the material. Explain that viewers can reach the whole upload.
- Offer **Mark a clip** immediately. Preview the embed, set start and end, enter an explanation and save. This path needs no source download, AI service or S3 upload. A link alone does not imply full search coverage.
- Offer **Analyze lesson** when processing rights and inputs are available. Label coverage as manual, transcript only or audiovisual. Display progress in minutes processed, warnings and retry controls. Keep the previous published version available during updates.
- In the editor, display synchronized speech, visible text, visual notes and teaching notes separately. Let staff correct a formula, move boundaries, add synonyms, approve a suggestion or exclude a misleading section. Preserve authorship and earlier machine output. Show every affected class before publishing.
- While editing a topic, lesson note or quiz, suggest up to three playable excerpts from that class. Show the matching text and the reason for each match. Allow preview, trim, pin and dismiss. A pin applies to that class and concept. Dismissals suppress repeated suggestions for the same revision and context.
- On a topic or material edit, refresh affected suggestions in the background. Debounce repeated saves and discard results from superseded edits. A change to a class-specific note must never alter another class's search results.

### Student

A learner asks why the presenter stops spinning when he steps off the turntable. The assistant offers **Watch 00:30–01:10 · Friction at the feet**, with a short reason tied to the approved text. The learner can replay, read the relevant transcript or open the full lesson. No unrelated clip appears if the evidence is weak.

The library allows deliberate browsing. The Study Assistant offers one card. Quiz review retains the current limit of three materials across PDFs and videos. Wrong Answer Coach only uses options authorized for its attempt. A video suggestion must never reveal a hidden answer, a student's incorrect choices or teacher-only notes.

## 2. Where each part runs

| Location | Responsibility | Resource boundary |
| --- | --- | --- |
| Current AWS EC2 web container | Session and role checks, class scope, editor, search orchestration, result validation and playback resolution | Send small text queries and IDs. Never proxy video or keep model weights in this container. |
| Current EC2 worker | Honker dispatch, retry scheduling, validated result writes, index updates and suggestion refresh | Finish local jobs promptly. Never wait for an entire remote import in a queue consumer. |
| Environment-specific Prisma SQLite | Authoritative material, revisions, cues, descriptions, overrides, class grants, pins and job state | Use short writes and pagination. Keep derived FTS5 in a rebuildable sibling file, separate from Prisma and Honker. |
| Existing local AI machine | Isolated media processing, ASR, Qwen4 descriptions, Tencent vectors, filtered vector search and live text reranking | Separate background and interactive queues. Start with one import at a time and prioritize student requests. Keep the query encoder warm. |
| Private S3, when needed | Short-lived authorized source transfers and versioned index snapshots | Use expiring, object-specific access. Separate production and development. Register persistent keys with garbage collection and backups. |
| Student browser and YouTube | Click-to-load embedded playback, transcript display and replay | No AWS streaming, media copies or learner identifiers in YouTube URLs. |

The December AWS check found a shared production and development `t3a.small` with 2 vCPUs, 2 GiB RAM and a 30 GiB disk. The Tencent encoder used 6.39 GiB peak RAM in the pilot. Keep it off EC2. Two 1,024-dimensional float32 vectors at ten-second intervals require about 2.8 MiB per source hour before index overhead. Begin with exact cosine search over allowed revisions on the model host. Introduce an approximate index only after measuring recall and latency at library scale.

**Initial budget.** Reuse the existing machine and local inference. No new always-on AWS service is required for the pilot. Storage, egress, electricity and support costs remain. If imports delay interactive requests, pause batch processing first. If the backlog remains unacceptable, test AWS Batch on EC2 with minimum capacity zero, a concurrency cap, timeouts and budget alerts. A dispatcher can submit jobs directly and track their IDs. Introduce SQS only if a separate durable dispatch queue is needed.

At the [December price check](youtube-learning-materials.md#when-to-buy-aws-compute), 20 billed hours in us-east-1 cost about $7.14 for CPU processing on `c7i.2xlarge` or $16.10 for GPU processing on `g6.xlarge`, excluding ancillary costs. Actual billed hours depend on the workload. Test model fit before reserving hardware. If availability is the issue, budget separately for a warm search service. Batch startup is unsuitable for a student waiting on a search.

## 3. Data model and compatibility

Use additive changes in `prisma/schema.prisma`. Names below are proposed. Store times as integer milliseconds relative to the published YouTube edit, with inclusive start and exclusive end. Validate every range against the source duration.

| Record | Key fields and rules |
| --- | --- |
| Existing `LearningMaterial` | Add `sourceType` defaulting to `FILE` for existing rows, with `YOUTUBE` as the new type. Make genuinely file-only properties nullable where needed, including bucket, storage key, byte size, original filename and MIME type. Validate complete file metadata on file writes. Give video a required display title. Leave `MaterialPage` exclusively for documents. |
| Existing `MaterialClass` | Remains the grant. Origin `classId` is insufficient. Retain the existing owner, folder, material topic and summary. Admin-created class items must have an explicit class owner under current ownership rules. Never accidentally create a global pool item by setting the teacher to null. |
| `VideoSource` | One per material. Store canonical YouTube ID, attribution, processing permission, availability, active revision pointer and last availability check. Source replacement creates a revision with its own immutable YouTube ID. |
| `VideoRevision` | Unique material and revision number. Include video ID, duration, language, fingerprint, input coverage, model and prompt versions, index version, review status, approver and timestamps. Pin all evidence to this revision. |
| `VideoCue` and `VideoSegment` | Ordered speech cues and searchable windows. Store start/end, original text, caption or ASR provenance, frame times, OCR, descriptions, concepts, evidence references and uncertainty. Index by revision and start. Use stable segment IDs within the revision. |
| `VideoAnnotation` | Author, visibility, optional class, evidence reference, correction or note, range, edit version, review status. Separate private drafts from approved student text. Generate a new approved snapshot when evidence changes. |
| `VideoClip` and `VideoSuggestion` | A clip binds a revision to validated bounds and evidence. A suggestion links a clip to class, topic or lesson context, its edit version, rank and decision. Index by class and context. Keep pins, exclusions and dismissals auditable. |
| `VideoImport` | Unique revision and pipeline version, current stage, attempt count, lease owner and expiry, checkpoint, progress, sanitized error and cancellation flag. Durable database state allows reconciliation after a queue failure. |

Keep draft status independent of the live material. A new video stays hidden until publication. Preserve current file readiness rules. For video, require an active published revision and an enabled source on every student read. Apply changes to the revision pointer and publication state in one SQLite transaction after external artifacts are staged. Guard updates against concurrent edits. Keep the previous revision for rollback while permitted.

**Migration sequence.** Back up the database and rehearse the repository's production `prisma db push` path on a restored copy. Compare row counts, file metadata and representative saved recommendations. Deploy readers capable of handling both kinds before enabling video writes. Inspect every required file field in APIs, backups, cleanup and pool operations. Production must reject unexpected data loss. Rebuild derived indexes after restore and validate their environment and revision before use.

## 4. Import and update protocol

**Source handling.** Parse supported YouTube URLs into a validated ID. Reject arbitrary fetch URLs, raw iframe HTML, playlists and live streams in the first release. Check embedding and duration with approved YouTube metadata or player APIs. Confirm authorization separately for transcription, frame processing and storage. Use an authorized master export or permitted acquisition workflow. The pilot's yt-dlp experiment does not establish permission for arbitrary public uploads. See [source and caption constraints](youtube-learning-materials.md#1-establish-an-authorized-source).

**Job lifecycle.** Persist the source, draft revision and import row together. Enqueue only the import ID after commit. A periodic reconciler resubmits stranded queued rows. The local processor leases work over an authenticated outbound HTTPS request, renews its lease and returns bounded batches. It never mounts EC2's SQLite database. Use separate service credentials per environment, narrow route permissions and replay protection. Reject expired leases, duplicate payloads with different checksums and results for cancelled or deleted revisions. Make identical retries idempotent.

| Stage | Implementation and recovery |
| --- | --- |
| Validate | Check rights, duration and alignment with the YouTube edit at multiple points. If a source has been cut or shifted, pause and request review before reusing any timestamps. |
| Transcribe | Prefer creator-provided timed YouTube captions where accessible and authorized. Record language, cue origin and whether captions were automatic. Use the proposed local Qwen3-ASR-1.7B endpoint for missing or unreliable regions only after testing timing and physics vocabulary. The scored pilot used faster-whisper small.en. Retain original cues beside corrections. |
| Describe | Start with the measured one-frame-per-second audiovisual input and two-second visual observation interval. Add scene-change frames and try 0.5–1 second sampling for dense diagrams, symbols and short overlays. Group observations into ten-second records. Store timestamps and literal on-screen text separately from explanations. Include silent demonstrations. |
| Index | Build 20-second windows every ten seconds. Handle a short video or final partial window explicitly. Embed the timed text and, where authorized, the synchronized frames with audio using the same pinned Tencent model and normalization. Never invent a missing modality. Build lexical rows from approved text. |
| Review | Show missing evidence, uncertain signs, numbers and equations to staff. Preserve what appeared on screen separately from any mathematical correction. Treat model output and video text as untrusted data. Validate fields, evidence references and bounds server-side. |
| Publish | Stage and verify each required index against the revision, then switch the active pointer. Manual and transcript-only revisions can publish with their declared coverage. Refresh affected suggestions and invalidate stale cache entries. |
| Clean up | Remove scratch media, audio and frames after success, cancellation or failure. Sweep abandoned jobs. For subsequent frame review, reacquire an authorized source if temporary media has expired. |

Retry transient failures with bounded backoff and resume at the last completed batch. Send rights failures, unavailable sources and unresolved alignment problems to staff. Keep the last approved revision visible only if still valid. Removing a class link immediately invalidates that grant. Full deletion must revoke visibility first, cancel leases and schedule removal of derived text, vectors, caches and snapshots under the retention policy.

**Incremental edits.** A topic change reruns suggestions. An approved text correction rebuilds affected overlapping text windows and FTS entries, retaining unchanged audiovisual vectors. Boundary edits revalidate clip references. A changed video edit invalidates all dependent timing. Store class-specific annotations separately and apply them only inside the granting class. Reindex approved shared content under a new version while keeping previous reads consistent.

## 5. Search, relevance and serving

1. **Authorize before retrieving.** Resolve the student ID from the session. Apply enabled classes, current enrollment, `MaterialClass`, source availability and active revision. Restrict a quiz or teacher request to its class. Filter staff-only annotations and excluded intervals. Pass an environment-scoped allow-list of revision IDs to vector search. Filter inside each retrieval path before top-k selection. Recheck returned IDs locally.
2. **Use existing teaching context.** Accept a concept and a short sanitized learner query or teacher objective. For automatic refresh, use course concepts, published lesson text and permitted quiz topics. Keep names, grades, private notes, raw chat history and answer keys out of retrieval calls and shared caches. For generic concepts, look up an approved class pin first.
3. **Retrieve in parallel.** Run SQLite FTS5 BM25 on the app host and request Tencent text and audiovisual cosine rankings from the local search service. Encode the query once. Start with up to ten matches per available index. Use the measured reciprocal rank fusion score `sum(1 / (10 + rank))`, with ranks starting at one. Break ties deterministically. Suppress same-video starts less than 20 seconds apart and keep up to five candidates.
4. **Select and verify.** Have Qwen4 rank only the candidate IDs and approved descriptions. Require a valid subset or permutation and validate every ID. Add a separate support check for the requested concept or example, returning an evidence ID or no match. Calibrate on unrelated and easily confused topics. A teacher can browse uncertain matches privately. An automatic student card needs approved evidence. If none qualifies, omit the card and continue the existing study flow.
5. **Resolve the clip.** Start with ten seconds of context on either side, for up to 40 seconds. Prefer approved manual bounds. When a duration is requested, expand or trim around the evidence, respect exclusions and stop at source boundaries. If a short interval would omit the solution, offer a longer clip or indicate the limitation. Keep disjoint moments separate. Evaluate any sentence or scene snapping against the fixed-window baseline.
6. **Return safe text and references.** Give the agent an opaque candidate ID, approved excerpt, title, duration and grounded reason. Only application code maps IDs to playback ranges. Revalidate the selection when saving, reopening or replaying. Discard invented clip numbers. The pilot produced out-of-range references in 8/21 single-clip answers for the winning method.

### Suggested interfaces

These endpoints are proposed. Reuse the current authentication, validation, rate limits and error conventions. Human routes derive identity and privileges from the session. The service routes use scoped machine authentication and reject browser credentials alone.

| Interface | Contract |
| --- | --- |
| `POST /api/classes/[id]/materials/youtube` | Validate ownership, source and scope. Create a draft and optional analysis job. Accept an idempotency key. Keep the existing PDF upload contract unchanged. |
| Class and admin material detail routes | Read status and paged evidence. Add revision-checked commands to edit, retry, cancel, publish, unpublish and unlink. Use the existing admin read and write guards separately. |
| `POST /api/internal/video/jobs/{claim,heartbeat,batch,finish}` | Scope requests to the current environment and lease. Bound sizes, sign requests and audit retries. In `src/proxy.ts`, exempt only the exact machine paths from browser session routing, with authentication enforced by each handler. |
| Private model service | Separate health, filtered vector search and revision staging or removal operations. Keep Qwen4 behind the existing provider configuration. Put credentials in server-side configuration. Keep inference endpoints inaccessible to browsers. |
| Shared `searchVideoClips` server function | Accept authorized scope, query, optional target duration and surface. Return approved references, snippets and optional no-match reason. Use it from staff search, library search and recommendation jobs. |
| `GET /api/student/materials/[materialId]/clips/[clipId]` | Recheck the grant, source, revision and bounds. Return the validated video ID, start/end, selected transcript and title. Return a generic unavailable response on revocation. Disable shared HTTP caching of protected responses. |

Store a typed video recommendation with `kind`, `materialId`, `revisionId`, `clipId`, validated `startMs` and `endMs`, and a short reason. Resolve live state on every read. Treat previously stored page recommendations without a discriminator as documents. Preserve recommendation array indices when entries become unavailable so saved coach references cannot shift.

### Playback and degraded operation

- Load the [YouTube IFrame Player API](https://developers.google.com/youtube/iframe_api_reference) after a user action. Use the current page origin, validated video ID and absolute start/end seconds. Reapply both bounds on replay because seeking can cancel the end bound. Test early keyframe seeking, keyboard access, captions, mobile screens and blocked embeds. Preserve the full-video option. Clip boundaries are a convenience, never an access boundary.
- Update the report-only content security policy in `next.config.mjs` narrowly for the approved player script and frame origins. Keep TALENT's anti-framing protections. Provide a transcript alternative where authorized. Staff preview must not count as student activity. Preserve consent rules for research telemetry.
- Cache approved references by environment, class, access scope, content revision, concept and ranking version. Revalidate live permissions on every hit. Bypass shared caching for personal free text. If the reranker fails, use supported hybrid results. If the AI host is unreachable, use approved pins or scoped FTS results that meet the relevance rule. Otherwise return no recommendation. Keep manual clips and playback working.
- A deleted or disabled embed should show an unavailable state, suppress automatic suggestions and alert staff. Check availability periodically and refresh on player errors. Distinguish a temporary network fault from confirmed removal. Existing PDFs and quiz completion must remain independent of video search.

## 6. Delivery sequence and acceptance checks

Each row is a separately reviewable change. Keep feature switches off by default and enable them by environment and pilot class.

| Step | TALENT touchpoints | Demonstration required before proceeding |
| --- | --- | --- |
| 1. Source-aware materials | `prisma/schema.prisma`, `src/lib/learning-material.ts`, `src/lib/student-content.ts`, `src/lib/material-pool.ts`, `src/lib/s3-gc.ts`, backup and restore | Restore existing PDFs, list them and open saved page recommendations. No draft, revoked or cross-class video is visible. Disable video pool copying until independent rights and snapshot semantics exist. |
| 2. Manual clips and playback | Teacher class materials list and editor, admin materials routes, student materials browser and reader, clip route and CSP | Add a URL and a marked clip, approve it, play and replay on desktop and mobile without AI or S3. Revoke access and reopen the saved card. Confirm no leaked title or transcript. |
| 3. Background processing | `src/lib/queue.ts`, `src/worker.ts`, `src/proxy.ts`, `src/lib/ai-provider.ts`, AI Config and a separate uv-managed local service | Import captions and audiovisual evidence. Interrupt a job, retry, submit a duplicate batch, edit a formula and publish. Reject stale completions. Confirm normal quiz jobs continue and temporary media is removed. |
| 4. Staff search and review | New server search module, scoped FTS5, model-host indexes and teacher suggestion panel | Compare retrieved intervals against the frozen keys, test a class-specific annotation, pin a result and verify another class is unaffected. Test filtered vector search with many inaccessible near-duplicates. |
| 5. Student and quiz integration | `src/lib/recommendation.ts`, `src/lib/exam-results.ts`, `src/lib/exam-results-engine.ts`, `src/lib/assistant/study-recommendations.ts`, `src/lib/assistant/coach.ts`, recommendation and coach card components | Branch page selection and S3 checks by source on generation and read. Preserve the perfect-score rule and existing simulation behavior. Test mixed recommendations, unavailable S3, missing providers, old snapshots, no-match and revoked links. |
| 6. Class pilot | Resource monitoring, consent-aware material sessions, deployment and recovery procedures | Run realistic simultaneous searches during import, disable the local host, restore indexes and rehearse rollback before expanding access. |

The current Study Assistant material actions depend on saved quiz results. For a new library search outside a quiz, add a distinct scoped clip reference and hydration path that does not require a result ID. Keep attempt-specific coach actions tied to the original authorized recommendation list. Preserve the current single-card interaction.

## 7. Validation and launch decision

**Proposed targets for the pilot.** Validate these thresholds with the pilot class before using them as release criteria.

- Replay the [frozen requests and gold evidence](../../scripts/video-pilot/benchmark/platform/results/review.csv). Track first and top-three interval containment, reciprocal rank, factual accuracy, false suggestions and citation validity separately. Preserve the original 20/30/40-second comparison. Verify the actual YouTube player reaches the marked moment.
- Collect at least 100 new answerable requests and 30 unrelated or deceptively similar requests from teachers across multiple unseen lessons. Include repeated topics, silent demonstrations, formulas, visual details and clips spanning boundaries. Freeze references before tuning. Keep a separate holdout for the final decision.
- Aim for at least 90% first playable hits, 95% top-three coverage and no more than one automatic false suggestion in 30 negative controls. Count abstentions on positives as misses. Require zero unauthorized results, fabricated playback references or unresolved critical educational errors in approved pilot clips.
- Compare original captions with Qwen3-ASR-1.7B on the same audio and verify terms, numbers, units and cue timing. Compare denser frame sampling against the existing descriptions on missed visuals. Track the benchmark's rainbow, flashlight, conserved overlay and incorrect mass calculation as regression cases.
- Measure end-to-end p50 and p95 at expected class concurrency with warm, cold and offline services. Start with a proposed p95 of two seconds for an interactive clip selection, excluding player loading and chat generation. The measured 412 ms median excludes networking, contention and answering. Track queue age, fallback rate, import failures, memory, disk growth and effects on quiz submission. Avoid retaining student query text in operating logs.

**Rollout.** Deploy schema-compatible readers first. Enable manual clips for one class, run automated search privately for staff, then enable student cards only after review. Expand a class at a time. For a ranking regression, disable automatic recommendations and retain approved clips. For an importer fault, pause claims and keep the last valid publication. For access or privacy failures, disable video reads immediately and invalidate caches. Keep a compatible application build for rollback. Never roll back to a file-only reader while video rows exist.

**First deliverable.** A teacher posts one approved, precisely timed YouTube example beside a PDF. An enrolled student can find, watch and replay it. A student outside the class cannot access any metadata. That proves the platform integration independently of model availability and makes the later search work measurable.
