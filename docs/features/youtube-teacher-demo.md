# YouTube lesson studio

## Shared dev demo

Open [Physics 101 · Forces & Motion](https://dev.ai4talent.org/teacher/classes/video-physics-demo/videos) as the existing dev test teacher. Administrators can open [Lesson Videos](https://dev.ai4talent.org/admin/videos). The first dev deployment creates the class and publishes the bike wheel, X-rays and Newton’s second law lessons with one example clip each. No students are enrolled automatically. Subsequent deployments leave edits in place.

Try **friction shoes turntable** in Find a moment, then select the marks around the shoes at 00:42. Compare the transcript, visual notes and AI description. Switch to Newton’s second law around 04:10 to see the teacher correction for the slide’s arithmetic. The timed evidence comes from the pilot. Keyword search works without a connected AI host. Live vector search, reranking and import require separately configured services.

## Local teacher demo

**Local demo only. Not production.** It uses its own SQLite file (`prisma/data/video-demo.db`) and a gitignored settings file (`.env.video-demo`). It never touches a live database, AWS or S3. The three lessons are Creative Commons physics uploads from the [December 18, 2026 pilot](../../scripts/video-pilot/README.md). Every transcript line, frame note, description, concept tag and vector is the pilot's real timed output, and the interface labels it **Pilot replay data · not live processing**. Lessons processed through the app are labelled **Processed in TALENT** instead.

See the [implementation plan](youtube-implementation-plan.md) for the design.

## Start it

```bash
scripts/video-demo/start.sh            # first run: env, schema, seed, build, services
scripts/video-demo/start.sh --reseed   # reset the demo class
scripts/video-demo/start.sh --stop     # stop the tmux sessions
```

The script prints the shared password, which is also saved to `prisma/data/video-demo-credentials.txt` (gitignored). Open <http://localhost:3000/login>. Port 3000 is required because the app's host allow-list includes `localhost:3000`.

| Login | What it shows |
| --- | --- |
| `video-teacher` | Owns *Physics 101 · Forces & Motion*, with two published lessons and one draft |
| `video-student` | Enrolled in Physics 101 |
| `video-outsider` | Enrolled only in *Physics 102 · Waves*, so sees no videos and gets 404s on direct links |
| `video-admin` | **Lesson Videos** in the admin sidebar, with the same studio for any class |

tmux sessions: `talent-yt-web` (next start), `talent-yt-worker` (dispatch + reconcile), `talent-yt-search` (local search service with a warm encoder on 127.0.0.1:11460), `talent-yt-proc` (local processor).

## Five minutes as a teacher

1. **Class → Learning Materials → Open lesson studio.** The studio opens on *Spinning Bike Wheel*. The timeline has four lanes: **Said**, **On screen** (frame ticks and a **T** where text is on screen), **Concepts**, and **Teacher**. The Teacher lane shows the approved clip *Friction at the feet*, a class pin and a synonym note.
2. **Click a block on the timeline.** The inspector shows what is said, the literal on-screen text (for example `F = ma`, `7150 kg`) with clickable frame times, the AI description (labelled as machine output) and the evidence.
3. **Find a moment.** Click the chip *Force diagrams · Find the diagram of opposing pushes…*, or type your own concept and goal. All lessons are searched at once. The best match opens: here the studio switches to *Newton's Second Law* and draws numbered bands on its timeline. Each match shows which paths found it (**Words / Meaning / Picture + sound**), Qwen4's reading order, and whether the support check confirmed the evidence. **How this was searched** lists every stage, with timings.
4. **Preview → Trim → save.** Press **Trim**, drag the black handles on the timeline (or use the arrow keys; Shift moves 5 s), add a title and explanation, keep **Approved**, and save.
5. **Correct and pin.** On the 4:10 moment of *Newton's Second Law*, read the existing note: the slide prints 25 kg, but 200 ÷ 0.8 = 250 kg. Add a **Search synonyms** note such as `lazy susan` on the bike lesson, then search `lazy susan`. It matches in Physics 101 only. **Pin** a match for a concept; the pin applies to this class and concept only.
6. **Publish → Student view.** Publish the draft *Newton's Second Law*. The confirmation lists every affected class. **Student view** shows exactly what students get.
7. **As `video-student`:** Course Materials lists the two published lessons (and the third once you publish it). Open *Spinning Bike Wheel* and ask *"why does he stop spinning when he steps off the turntable?"* You get one card, **Watch 0:30–1:10 · Friction at the feet**. An unrelated question (a laser wavelength) gets no card.
8. **Background analysis:** in **Publish**, choose **Analyze again**. The worker checks availability and the processor leases the job. A progress bar runs through Checking source → Speech → Frames → Search index. A new revision then waits for review, while the published one stays live.

## Fallbacks

| Unavailable | What still works |
| --- | --- |
| YouTube embed (network, CSP, embedding disabled) | Click-to-load fallback with **Open on YouTube at 0:30**. Timeline, transcript, evidence and clip editing are unaffected. |
| Local Qwen4 (`127.0.0.1:11440`) | Fused hybrid order is used; a yellow banner names the reduced mode. Students get a card only from a pin or an approved clip. |
| Search service or encoder | Word search (FTS5) only, flagged in the banner. Without the checkpoint, the six benchmark chips still get their frozen query vectors. |
| Processor stopped | Jobs stay **Waiting for the local processor**. The worker's reconciler returns expired leases to the queue and fails a job after 3 attempts. |

## Demo data vs production

- `dataOrigin = PILOT_DEMO` marks seeded sources. In pilot revisions, vectors are copied from `scripts/video-pilot/benchmark/results/vectors.npz`. A teacher's corrected description is re-embedded; audiovisual vectors are never invented.
- The `.env.video-demo` reranker fallback (`VIDEO_RERANK_LOCAL_*`) is loopback-only and ignored when `APP_ENV=prod`. Production uses the new **AI Config → YouTube Lesson Ranking** (`video_rerank`) assignment. Student text is sent only to a provider of type `local`.
- Feature switches: `VIDEO_FEATURE_ENABLED` (server) and `NEXT_PUBLIC_VIDEO_FEATURE_ENABLED` (sidebar). Both default off. With them off, every new page and route returns 404.

## Measured in this build

`npx tsx scripts/video-demo/replay-benchmark.ts` runs the 25 frozen requests through TALENT's actual search path: scoped FTS5, live WeMM encoding on the local service, Qwen4 rerank and the support check. Result: **first playable hit 20/21, top three 21/21, student cards on unrelated requests 0/4, p50 647 ms / p95 885 ms** on this machine. This reproduces method C from the benchmark, including its one miss (X5). The support check also declined two real positives (X1 and X9). Those requests would get no automatic student card.

## Where things live

| Area | Files |
| --- | --- |
| Schema | `prisma/schema.prisma`: `LearningMaterial.sourceType` plus `VideoSource`, `VideoRevision`, `VideoCue`, `VideoSegment`, `VideoAnnotation`, `VideoClip`, `VideoSuggestion`, `VideoImport` |
| Server | `src/lib/video/*`: access scope, FTS sibling index, vector client, rerank, search, studio edits, import protocol, signing |
| Routes | `api/classes/[id]/materials/youtube`, `api/classes/[id]/videos/**`, `api/student/videos/search`, `api/student/materials/[id]/clips/[clipId]`, `api/internal/video/jobs/{claim,heartbeat,batch,finish}` |
| UI | `src/components/video/*`; pages under `teacher/classes/[id]/videos`, `admin/videos`, and the student material reader |
| Local services | `scripts/video-pilot/service/search_service.py`, `scripts/video-pilot/service/processor.py` |
| Tests | `src/lib/video/*.test.ts`, `test/video.route.test.ts` |
