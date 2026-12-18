"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readVideoResponse } from "./read-video-response";
import Link from "next/link";
import { ArrowLeft, FlaskConical, Plus, Radio, X } from "lucide-react";
import { formatTimestamp } from "@/lib/video/core";
import type { StudioData } from "@/lib/video/studio";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";
import { LessonTimeline, type Range } from "./lesson-timeline";
import { MomentInspector, type MatchExplanation } from "./moment-inspector";
import {
  FindMoments,
  type SearchResult,
  type VideoCandidate,
} from "./find-moments";
import { ClipPanel, type ClipDraft, type PanelClip } from "./clip-panel";
import { PublishPanel } from "./publish-panel";
import { StudentLessonView } from "./student-lesson-view";
import { AddYouTubeDialog } from "./add-youtube-dialog";

export type StudioVideo = {
  id: string;
  title: string;
  youtubeId: string;
  durationMs: number;
  channelTitle: string | null;
  dataOrigin: string;
  published: boolean;
  latest: {
    status: string;
    coverage: string;
    cues: number;
    clips: number;
  } | null;
};

const EMPTY_DRAFT: ClipDraft = {
  clipId: null,
  title: "",
  explanation: "",
  concept: "",
  approved: true,
  shared: false,
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  return readVideoResponse<T>(res, "Request failed (" + res.status + ")");
}

type StudioProps = {
  classId: string;
  className: string;
  backHref: string;
  basePath: string;
  initialData: StudioData;
  initialVideos: StudioVideo[];
  topics: { id: string; name: string }[];
  viewerRole: "TEACHER" | "ADMIN";
};
function useStudioController({
  initialData,
  initialVideos,
  classId,
  basePath,
  className,
}: StudioProps) {
  const [data, setData] = useState<StudioData>(initialData);
  const [videos, setVideos] = useState(initialVideos);
  const materialId = data.material.id;
  const player = useRef<PlayerHandle>(null);

  const [selectedCueId, setSelectedCueId] = useState<string | null>(
    data.cues[0]?.id ?? null,
  );
  const [selection, setSelection] = useState<Range | null>(null);
  const [draft, setDraft] = useState<ClipDraft>(EMPTY_DRAFT);
  const [playhead, setPlayhead] = useState<number | null>(null);
  // Range queued for the player across a lesson switch (the player remounts).
  const [cued, setCued] = useState<Range | null>(null);
  const [search, setSearch] = useState<{
    result: SearchResult | null;
    loading: boolean;
    error: string | null;
  }>({
    result: null,
    loading: false,
    error: null,
  });
  const [activeHit, setActiveHit] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);
  const [studentView, setStudentView] = useState(false);
  const [tab, setTab] = useState<"matches" | "clip" | "publish">("matches");
  const lastQuery = useRef<{ context: string; query: string } | null>(null);
  const toolsPanel = useRef<HTMLElement>(null);
  const searchSeq = useRef(0);

  const say = (tone: "ok" | "error", text: string) => setNotice({ tone, text });

  const reload = useCallback(
    async (id = materialId) => {
      const next = await api<StudioData>(
        `/api/classes/${classId}/videos/${id}`,
      );
      setData(next);
      return next;
    },
    [classId, materialId],
  );

  const refreshList = useCallback(async () => {
    const r = await api<{ videos: StudioVideo[] }>(
      `/api/classes/${classId}/videos`,
    );
    setVideos(r.videos);
  }, [classId]);

  // Poll while an analysis is running.
  const running =
    data.latestImport &&
    (data.latestImport.status === "QUEUED" ||
      data.latestImport.status === "LEASED");
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => {
      reload().catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(t);
  }, [running, reload]);

  const switchVideo = useCallback(
    async (id: string, then?: (d: StudioData) => void) => {
      if (id === materialId) {
        then?.(data);
        return;
      }
      setBusy("switch");
      try {
        const next = await reload(id);
        setSelection(null);
        setDraft(EMPTY_DRAFT);
        setPlayhead(null);
        setCued(null);
        setSelectedCueId(next.cues[0]?.id ?? null);
        window.history.replaceState(null, "", `${basePath}/${id}`);
        then?.(next);
      } catch (e) {
        say(
          "error",
          e instanceof Error ? e.message : "Couldn't open that lesson.",
        );
      } finally {
        setBusy(null);
      }
    },
    [materialId, data, reload, basePath],
  );

  // ── Search ────────────────────────────────────────────────────────────────
  const runSearch = useCallback(
    async (context: string, query: string) => {
      lastQuery.current = { context, query };
      const seq = ++searchSeq.current;
      setSearch((s) => ({ ...s, loading: true, error: null }));
      setTab("matches");
      try {
        const result = await api<SearchResult>(
          `/api/classes/${classId}/videos/search`,
          {
            method: "POST",
            body: JSON.stringify({ context, query }),
          },
        );
        if (seq !== searchSeq.current) return; // a newer search superseded this one
        setSearch({ result, loading: false, error: null });
        // Open the best match, switching lessons if it lives in another one.
        const first = result.candidates[0];
        if (first) focusCandidate(first);
      } catch (e) {
        if (seq !== searchSeq.current) return;
        setSearch((s) => ({
          ...s,
          loading: false,
          error: e instanceof Error ? e.message : "Search failed.",
        }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusCandidate is re-created each render; it reads current lesson state
    [classId, materialId, data],
  );

  const candidateKey = (c: VideoCandidate) => `${c.revisionId}:${c.segmentId}`;

  function focusCandidate(c: VideoCandidate, play = false) {
    const sameLesson = c.materialId === materialId;
    const apply = (d: StudioData) => {
      setActiveHit(candidateKey(c));
      const cue =
        d.cues.find(
          (q) => q.startMs <= c.window.startMs && q.endMs > c.window.startMs,
        ) ?? d.cues[0];
      if (cue) setSelectedCueId(cue.id);
      if (!sameLesson) {
        // The player remounts for the new video; hand it the range as props.
        setCued({ ...c.playback });
        return;
      }
      if (play) player.current?.playRange(c.playback.startMs, c.playback.endMs);
      else player.current?.cueRange(c.playback.startMs, c.playback.endMs);
    };
    if (sameLesson) apply(data);
    else void switchVideo(c.materialId, apply);
  }

  const trimCandidate = (c: VideoCandidate) => {
    const apply = (d: StudioData) => {
      setActiveHit(candidateKey(c));
      setSelection({ ...c.playback });
      const ctx = search.result?.context ?? "";
      setDraft({
        ...EMPTY_DRAFT,
        title: c.clip?.title ?? "",
        explanation: c.clip?.explanation ?? "",
        concept: ctx,
      });
      const cue = d.cues.find(
        (q) => q.startMs <= c.window.startMs && q.endMs > c.window.startMs,
      );
      if (cue) setSelectedCueId(cue.id);
      if (c.materialId === materialId)
        player.current?.cueRange(c.playback.startMs, c.playback.endMs);
      else setCued({ ...c.playback });
      setTab("clip");
      window.requestAnimationFrame(() =>
        toolsPanel.current?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        }),
      );
    };
    if (c.materialId === materialId) apply(data);
    else void switchVideo(c.materialId, apply);
  };

  const decide = async (
    c: VideoCandidate,
    decision: "PINNED" | "DISMISSED" | "CLEAR",
  ) => {
    const r = search.result;
    if (!r) return;
    try {
      await api(`/api/classes/${classId}/videos/decisions`, {
        method: "POST",
        body: JSON.stringify({
          revisionId: c.revisionId,
          context: r.context || r.query,
          startMs: c.playback.startMs,
          endMs: c.playback.endMs,
          decision,
          reason: c.support?.status === "supported" ? c.support.evidence : "",
          clipId: c.clip?.id ?? null,
        }),
      });
      say(
        "ok",
        decision === "PINNED"
          ? `Pinned for “${r.context || r.query}” in ${className}. Other classes are unaffected.`
          : decision === "DISMISSED"
            ? "Dismissed. It won't be suggested again for this context."
            : "Pin removed.",
      );
      if (lastQuery.current)
        await runSearch(lastQuery.current.context, lastQuery.current.query);
      await reload();
    } catch (e) {
      say(
        "error",
        e instanceof Error ? e.message : "Couldn't save that decision.",
      );
    }
  };

  const selectedCue = data.cues.find((c) => c.id === selectedCueId) ?? null;

  return {
    data,
    videos,
    materialId,
    player,
    selectedCueId,
    setSelectedCueId,
    selection,
    setSelection,
    draft,
    setDraft,
    playhead,
    setPlayhead,
    cued,
    search,
    setSearch,
    activeHit,
    setActiveHit,
    busy,
    setBusy,
    notice,
    setNotice,
    clipError,
    setClipError,
    studentView,
    setStudentView,
    tab,
    setTab,
    toolsPanel,
    searchSeq,
    say,
    reload,
    refreshList,
    running,
    switchVideo,
    runSearch,
    candidateKey,
    focusCandidate,
    trimCandidate,
    decide,
    selectedCue,
  };
}
type StudioController = ReturnType<typeof useStudioController>;
function clipActions(
  classId: string,
  {
    selection,
    data,
    setBusy,
    setClipError,
    draft,
    activeHit,
    materialId,
    reload,
    say,
    setDraft,
    setSelection,
    refreshList,
  }: StudioController,
) {
  // ── Clips ─────────────────────────────────────────────────────────────────
  const saveClip = async () => {
    if (!selection || !data.revision) return;
    setBusy("clip");
    setClipError(null);
    try {
      const body = {
        revisionId: data.revision.id,
        title: draft.title,
        explanation: draft.explanation,
        concept: draft.concept || null,
        startMs: Math.round(selection.startMs),
        endMs: Math.round(selection.endMs),
        status: draft.approved ? "APPROVED" : "DRAFT",
        origin: activeHit ? "SEARCH" : "MANUAL",
        shared: draft.shared,
      };
      if (draft.clipId)
        await api(
          `/api/classes/${classId}/videos/${materialId}/clips/${draft.clipId}`,
          {
            method: "PATCH",
            body: JSON.stringify(body),
          },
        );
      else
        await api(`/api/classes/${classId}/videos/${materialId}/clips`, {
          method: "POST",
          body: JSON.stringify(body),
        });
      await reload();
      say(
        "ok",
        `Clip “${draft.title}” saved${draft.approved ? " and approved" : " as a draft"}.`,
      );
      setDraft(EMPTY_DRAFT);
      setSelection(null);
      refreshList().catch(() => undefined);
    } catch (e) {
      setClipError(e instanceof Error ? e.message : "Couldn't save the clip.");
    } finally {
      setBusy(null);
    }
  };

  const deleteClip = async (c: PanelClip) => {
    if (!window.confirm(`Delete the clip “${c.title}”?`)) return;
    try {
      await api(`/api/classes/${classId}/videos/${materialId}/clips/${c.id}`, {
        method: "DELETE",
      });
      await reload();
      say("ok", "Clip deleted.");
    } catch (e) {
      say(
        "error",
        e instanceof Error ? e.message : "Couldn't delete the clip.",
      );
    }
  };

  return { saveClip, deleteClip };
}

function lessonActions(
  classId: string,
  { data, selectedCue, reload, refreshList, setBusy, say }: StudioController,
) {
  const materialId = data.material.id;
  const addAnnotation = async (a: {
    kind: string;
    field: string | null;
    body: string;
    visibility: "STAFF" | "STUDENT";
    shared: boolean;
  }) => {
    if (!selectedCue || !data.revision) return false;
    setBusy("note");
    try {
      await api(`/api/classes/${classId}/videos/${materialId}/annotations`, {
        method: "POST",
        body: JSON.stringify({
          revisionId: data.revision.id,
          expectedEditVersion: data.revision.editVersion,
          cueId: selectedCue.id,
          ...a,
          startMs: selectedCue.startMs,
          endMs: selectedCue.endMs,
        }),
      });
      await reload();
      say(
        "ok",
        a.kind === "CORRECTION" && a.field === "description" && a.shared
          ? "Correction saved. Search text for the overlapping windows was rebuilt."
          : a.kind === "SYNONYM"
            ? "Synonyms saved. Searches in this class now match them."
            : a.kind === "EXCLUDE"
              ? "This moment is now excluded from suggestions."
              : "Note saved.",
      );
      return true;
    } catch (e) {
      say("error", e instanceof Error ? e.message : "Couldn't save the note.");
      if (e instanceof Error && e.message.includes("Reload"))
        reload().catch(() => undefined);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const deleteAnnotation = async (id: string) => {
    try {
      await api(
        `/api/classes/${classId}/videos/${materialId}/annotations/${id}`,
        { method: "DELETE" },
      );
      await reload();
    } catch (e) {
      say(
        "error",
        e instanceof Error ? e.message : "Couldn't delete the note.",
      );
    }
  };

  // ── Publish / import ──────────────────────────────────────────────────────
  const publish = async () => {
    if (!data.revision) return;
    const names = data.material.classes.map((c) => c.name).join(", ");
    if (
      !window.confirm(
        `Publish revision ${data.revision.number} to: ${names}?\n\nEnrolled students will see the lesson and its approved clips.`,
      )
    )
      return;
    setBusy("publish");
    try {
      const r = await api<{ vectorsStaged: boolean }>(
        `/api/classes/${classId}/videos/${materialId}/publish`,
        {
          method: "POST",
          body: JSON.stringify({
            action: "publish",
            revisionId: data.revision.id,
            expectedEditVersion: data.revision.editVersion,
          }),
        },
      );
      await reload();
      await refreshList();
      say(
        "ok",
        r.vectorsStaged
          ? `Published to ${names}.`
          : `Published to ${names}. The model host was unreachable, so search uses words only until it's back.`,
      );
    } catch (e) {
      say("error", e instanceof Error ? e.message : "Couldn't publish.");
    } finally {
      setBusy(null);
    }
  };
  const unpublish = async () => {
    if (
      !window.confirm(
        "Hide this lesson from students? Clips and notes are kept.",
      )
    )
      return;
    setBusy("unpublish");
    try {
      await api(`/api/classes/${classId}/videos/${materialId}/publish`, {
        method: "POST",
        body: JSON.stringify({ action: "unpublish" }),
      });
      await reload();
      await refreshList();
      say(
        "ok",
        "Unpublished. Students no longer see this lesson; saved links show it as unavailable.",
      );
    } catch (e) {
      say("error", e instanceof Error ? e.message : "Couldn't unpublish.");
    } finally {
      setBusy(null);
    }
  };
  const importAction = async (action: "analyze" | "cancel" | "retry") => {
    setBusy("import");
    try {
      await api(`/api/classes/${classId}/videos/${materialId}/import`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await reload();
      say(
        "ok",
        action === "analyze"
          ? "Analysis queued on the local processor."
          : action === "cancel"
            ? "Cancelling…"
            : "Retry queued.",
      );
    } catch (e) {
      say("error", e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };

  return { addAnnotation, deleteAnnotation, publish, unpublish, importAction };
}
function StudioHeader({
  backHref,
  viewerRole,
  className,
  data,
  classId,
  topics,
  videos,
  switchVideo,
  refreshList,
  result,
}: Pick<
  StudioProps,
  "backHref" | "viewerRole" | "className" | "classId" | "topics"
> & {
  data: StudioData;
  videos: StudioVideo[];
  switchVideo: (id: string) => Promise<void>;
  refreshList: () => Promise<void>;
  result: SearchResult | null;
}) {
  const materialId = data.material.id;
  const isDemo = data.source.dataOrigin === "PILOT_DEMO";
  return (
    <>
      {" "}
      {/* Header */}
      <div className="flex flex-wrap items-start gap-3">
        <Link
          href={backHref}
          className="mt-1 rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Back to class materials"
        >
          <ArrowLeft className="size-5" />
        </Link>
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-xs text-muted-foreground">
            {className} · Lesson videos
            {viewerRole === "ADMIN" ? " · administrator" : ""}
          </p>
          <h1 className="text-xl leading-tight sm:text-2xl">
            {data.material.title}
          </h1>
          <p className="text-xs text-muted-foreground">
            {data.source.attribution ?? data.source.channelTitle ?? "YouTube"}
            {data.source.license ? ` · ${data.source.license}` : ""} ·{" "}
            {formatTimestamp(data.source.durationMs)}
          </p>
        </div>
        {isDemo ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-yellow-600/40 bg-yellow-50 px-3 py-1 text-xs font-medium text-yellow-900 dark:bg-yellow-500/10 dark:text-yellow-200"
            title="Timed evidence replayed from the December 18, 2026 pilot. Not live processing, not production data."
          >
            <FlaskConical className="size-3.5" aria-hidden /> Pilot replay data
            · not live processing
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium">
            <Radio className="size-3.5" aria-hidden /> Processed in TALENT
          </span>
        )}
      </div>
      {/* Lesson switcher */}
      <nav
        aria-label="Lessons in this class"
        className="flex gap-2 overflow-x-auto pb-1"
      >
        {videos.map((v) => (
          <button
            key={v.id}
            type="button"
            onClick={() => switchVideo(v.id)}
            aria-current={v.id === materialId ? "page" : undefined}
            className={cn(
              "flex w-64 shrink-0 items-center gap-2.5 rounded-[var(--radius)] border p-1.5 pr-3 text-left transition-colors duration-[var(--motion-fast)]",
              v.id === materialId
                ? "border-foreground bg-accent/50"
                : "hover:bg-accent/40",
            )}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- static YouTube thumbnail */}
            <img
              src={`https://i.ytimg.com/vi/${v.youtubeId}/mqdefault.jpg`}
              alt=""
              className="h-10 w-16 shrink-0 rounded-sm bg-muted object-cover"
              referrerPolicy="no-referrer"
            />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">
                {v.title}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {v.published
                  ? "Published"
                  : v.latest?.status === "PROCESSING"
                    ? "Analyzing…"
                    : "Draft"}{" "}
                · {formatTimestamp(v.durationMs)}
                {hitsCount(result, v.id) > 0 && (
                  <span className="ml-1 rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
                    {hitsCount(result, v.id)} match
                    {hitsCount(result, v.id) === 1 ? "" : "es"}
                  </span>
                )}
              </span>
            </span>
          </button>
        ))}
        <AddYouTubeDialog
          classId={classId}
          topics={topics}
          trigger={
            <span className="flex h-full w-44 shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius)] border border-dashed p-3 text-sm text-muted-foreground hover:bg-accent/40 hover:text-foreground">
              <Plus className="size-4" /> Add YouTube lesson
            </span>
          }
          onCreated={async (id) => {
            await refreshList();
            await switchVideo(id);
          }}
        />
      </nav>
    </>
  );
}
type LessonHits = { c: VideoCandidate; rank: number }[];
function StudioTools({
  studio,
  hitsHere,
  actions,
  classId,
}: {
  studio: StudioController;
  hitsHere: LessonHits;
  actions: ReturnType<typeof lessonActions>;
  classId: string;
}) {
  const {
    toolsPanel,
    selection,
    setSelection,
    setDraft,
    player,
    data,
    tab,
    setTab,
    busy,
    draft,
    clipError,
    activeHit,
    search,
    focusCandidate,
    trimCandidate,
    setStudentView,
  } = studio;
  const { publish, unpublish, importAction } = actions;
  const { saveClip, deleteClip } = clipActions(classId, studio);
  return (
    <section
      ref={toolsPanel}
      className="scroll-mt-4 rounded-[var(--radius)] border bg-card"
    >
      <div role="tablist" aria-label="Lesson tools" className="flex border-b">
        {(
          [
            ["matches", "Matches in this lesson"],
            ["clip", selection ? "Clip ●" : "Clips"],
            ["publish", "Publish"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "flex-1 border-b-2 px-3 py-2.5 text-sm transition-colors",
              tab === k
                ? "border-foreground font-medium"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="p-4" role="tabpanel">
        {tab === "matches" && (
          <MatchesHere
            hits={hitsHere}
            active={activeHit}
            hasSearch={!!search.result}
            onPick={(c) => focusCandidate(c)}
            onPlay={(c) => focusCandidate(c, true)}
            onTrim={trimCandidate}
            otherCount={
              (search.result?.candidates.length ?? 0) - hitsHere.length
            }
          />
        )}
        {tab === "clip" && (
          <ClipPanel
            selection={selection}
            durationMs={data.source.durationMs}
            draft={draft}
            clips={data.clips}
            saving={busy === "clip"}
            error={clipError}
            onSelection={(r) => {
              setSelection(r);
              if (!r) setDraft(EMPTY_DRAFT);
            }}
            onDraft={setDraft}
            onSave={saveClip}
            onPreview={(r) => player.current?.playRange(r.startMs, r.endMs)}
            onEdit={(c) => {
              setSelection({ startMs: c.startMs, endMs: c.endMs });
              setDraft({
                clipId: c.id,
                title: c.title,
                explanation: c.explanation,
                concept: c.concept ?? "",
                approved: c.status === "APPROVED",
                shared: c.classId === null,
              });
              player.current?.cueRange(c.startMs, c.endMs);
            }}
            onDelete={deleteClip}
          />
        )}
        {tab === "publish" && (
          <PublishPanel
            data={data}
            busy={busy}
            onPublish={publish}
            onUnpublish={unpublish}
            onStudentView={() => setStudentView(true)}
            onImport={importAction}
          />
        )}
      </div>
    </section>
  );
}
function StudentPreview({
  data,
  className,
  studentView,
  setStudentView,
}: {
  data: StudioData;
  className: string;
  studentView: boolean;
  setStudentView: (open: boolean) => void;
}) {
  const studentClips = data.clips.filter((c) => c.status === "APPROVED");
  return (
    <Dialog open={studentView} onOpenChange={setStudentView}>
      <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto">
        <DialogTitle>Student view · {className}</DialogTitle>
        <DialogDescription>
          {data.source.publishedRevisionId === data.revision?.id
            ? "Exactly what an enrolled student sees for this lesson. Staff-only notes, synonyms and drafts are hidden."
            : "Preview of this revision. Students will see these changes once you publish."}
        </DialogDescription>
        <StudentLessonView
          title={data.material.title}
          youtubeId={data.source.youtubeId}
          attribution={data.source.attribution}
          clips={studentClips}
          moments={data.cues.map((c) => ({
            startMs: c.startMs,
            endMs: c.endMs,
            transcript: c.transcript,
          }))}
          notes={data.annotations
            .filter((a) => a.kind === "NOTE" && a.visibility === "STUDENT")
            .map((a) => ({
              body: a.body,
              startMs: a.startMs,
              endMs: a.endMs,
            }))}
          initialClipId={studentClips[0]?.id ?? null}
        />
      </DialogContent>
    </Dialog>
  );
}

function matchForCue(
  hits: LessonHits,
  { selectedCue, candidateKey, activeHit }: StudioController,
): MatchExplanation | null {
  if (!selectedCue) return null;
  const hit = hits.find(({ c }) => candidateKey(c) === activeHit);
  if (
    !hit ||
    selectedCue.startMs >= hit.c.window.endMs ||
    hit.c.window.startMs >= selectedCue.endMs
  )
    return null;
  return { ...hit.c, rank: hit.rank };
}

function StudioTimeline({
  studio,
  hitsHere,
}: {
  studio: StudioController;
  hitsHere: LessonHits;
}) {
  const {
    data,
    candidateKey,
    selection,
    selectedCueId,
    activeHit,
    playhead,
    setSelectedCueId,
    player,
    setSelection,
    setTab,
    setPlayhead,
    focusCandidate,
    running,
  } = studio;
  const pins = data.decisions
    .filter((d) => d.decision === "PINNED")
    .map((d) => ({ startMs: d.startMs, endMs: d.endMs }));
  return (
    <section
      className="rounded-[var(--radius)] border bg-card px-4 pb-4 pt-8"
      aria-label="Lesson timeline"
    >
      {data.cues.length > 0 ? (
        <LessonTimeline
          durationMs={data.source.durationMs}
          cues={data.cues}
          annotations={data.annotations}
          clips={data.clips}
          hits={hitsHere.map(({ c, rank }) => ({
            key: candidateKey(c),
            rank,
            startMs: c.playback.startMs,
            endMs: c.playback.endMs,
            pinned: c.pinned,
          }))}
          pins={pins}
          selection={selection}
          selectedCueId={selectedCueId}
          activeHitKey={activeHit}
          playheadMs={playhead}
          onSelectCue={(id) => {
            setSelectedCueId(id);
            const cue = data.cues.find((c) => c.id === id);
            if (cue) player.current?.cueRange(cue.startMs, cue.endMs);
          }}
          onSelectionChange={(r) => {
            setSelection(r);
            if (r) setTab("clip");
          }}
          onSeek={(ms) => {
            setPlayhead(ms);
            player.current?.seek(ms);
          }}
          onSelectHit={(key) => {
            const hit = hitsHere.find(({ c }) => candidateKey(c) === key);
            if (hit) focusCandidate(hit.c);
          }}
        />
      ) : (
        <div className="py-6 text-center text-sm text-muted-foreground">
          {running
            ? "The lesson is being analyzed. The timeline fills in when the processor reports back."
            : "This lesson has no timed evidence yet: you can still mark clips by time in the Clips tab, or run an analysis."}
          {!running && data.revision && (
            <div className="mt-3">
              <button
                type="button"
                className="rounded-[var(--radius)] border px-3 py-1.5 text-foreground hover:bg-accent"
                onClick={() => {
                  setSelection({
                    startMs: 0,
                    endMs: Math.min(30_000, data.source.durationMs),
                  });
                  setTab("clip");
                }}
              >
                Mark a clip by time
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function VideoStudio(props: StudioProps) {
  const { classId, className, viewerRole, topics, backHref } = props;
  const studio = useStudioController(props);
  const {
    data,
    videos,
    materialId,
    player,
    setSelection,
    setDraft,
    setPlayhead,
    cued,
    search,
    setSearch,
    activeHit,
    setActiveHit,
    busy,
    notice,
    setNotice,
    studentView,
    setStudentView,
    setTab,
    searchSeq,
    refreshList,
    switchVideo,
    runSearch,
    focusCandidate,
    trimCandidate,
    decide,
    selectedCue,
  } = studio;
  const actions = lessonActions(classId, studio);

  // ── Derived ───────────────────────────────────────────────────────────────
  const hitsHere = useMemo(
    () =>
      (search.result?.candidates ?? [])
        .map((c, i) => ({ c, rank: i + 1 }))
        .filter(({ c }) => c.materialId === materialId),
    [search.result, materialId],
  );
  const match = matchForCue(hitsHere, studio);
  const isDemo = data.source.dataOrigin === "PILOT_DEMO";

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-4 sm:p-6">
      <StudioHeader
        {...{
          classId,
          className,
          viewerRole,
          topics,
          backHref,
          data,
          videos,
          switchVideo,
          refreshList,
        }}
        result={search.result}
      />

      {/* Search */}
      <section className="rounded-[var(--radius)] border bg-card p-4">
        <h2 className="mb-2 text-sm">Find a moment</h2>
        <FindMoments
          result={search.result}
          loading={search.loading}
          error={search.error}
          activeKey={activeHit}
          currentMaterialId={materialId}
          onSearch={runSearch}
          onClear={() => {
            searchSeq.current++;
            setSearch({ result: null, loading: false, error: null });
            setActiveHit(null);
          }}
          onSelect={(c) => focusCandidate(c)}
          onPreview={(c) => focusCandidate(c, true)}
          onTrim={trimCandidate}
          onDecide={decide}
        />
      </section>

      {/* Player + side panel */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <div
          className={cn(
            "space-y-3 transition-opacity",
            busy === "switch" && "opacity-60",
          )}
        >
          <YouTubePlayer
            key={data.source.youtubeId}
            ref={player}
            youtubeId={data.source.youtubeId}
            title={data.material.title}
            startMs={cued?.startMs ?? selectedCue?.startMs ?? 0}
            endMs={cued?.endMs ?? null}
            onTime={setPlayhead}
            caption={
              isDemo
                ? "Pilot replay: evidence and timings still work without the embed."
                : undefined
            }
          />
          {notice && (
            <p
              role="status"
              className={cn(
                "flex items-start gap-2 rounded-[var(--radius)] border p-2.5 text-sm",
                notice.tone === "ok"
                  ? "border-green-700/30 bg-green-50 text-green-900 dark:bg-green-500/10 dark:text-green-200"
                  : "border-destructive/40 bg-destructive/5 text-destructive",
              )}
            >
              <span className="flex-1">{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss message"
                className="opacity-60 hover:opacity-100"
              >
                <X className="size-4" />
              </button>
            </p>
          )}
        </div>
        <StudioTools
          studio={studio}
          hitsHere={hitsHere}
          actions={actions}
          classId={classId}
        />
      </div>

      <StudioTimeline studio={studio} hitsHere={hitsHere} />

      {/* Inspector */}
      <section
        className="rounded-[var(--radius)] border bg-card p-4"
        aria-label="Moment inspector"
      >
        <MomentInspector
          cue={selectedCue}
          annotations={data.annotations}
          match={match}
          canEdit={!!data.revision}
          saving={busy === "note"}
          onPlay={(s, e) => player.current?.playRange(s, e)}
          onSeek={(ms) => {
            setPlayhead(ms);
            player.current?.seek(ms);
          }}
          onSelectRange={(s, e) => {
            setSelection({
              startMs: s,
              endMs: Math.min(data.source.durationMs, e + 10_000),
            });
            setDraft({ ...EMPTY_DRAFT, concept: search.result?.context ?? "" });
            setTab("clip");
          }}
          onAdd={actions.addAnnotation}
          onDelete={actions.deleteAnnotation}
        />
      </section>

      <StudentPreview {...{ data, className, studentView, setStudentView }} />
    </div>
  );
}

function hitsCount(result: SearchResult | null, materialId: string) {
  return (
    result?.candidates.filter((c) => c.materialId === materialId).length ?? 0
  );
}

function MatchesHere({
  hits,
  active,
  hasSearch,
  otherCount,
  onPick,
  onPlay,
  onTrim,
}: {
  hits: { c: VideoCandidate; rank: number }[];
  active: string | null;
  hasSearch: boolean;
  otherCount: number;
  onPick: (c: VideoCandidate) => void;
  onPlay: (c: VideoCandidate) => void;
  onTrim: (c: VideoCandidate) => void;
}) {
  if (!hasSearch)
    return (
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>
          Search above to light up matching moments on this lesson&apos;s
          timeline.
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-[13px]">
          <li>
            Type a concept and a teaching goal, or try a benchmark request.
          </li>
          <li>Read why each moment matched, then preview it.</li>
          <li>
            Trim it into a clip, correct the evidence, pin it for your class.
          </li>
          <li>Publish, then check the Student view.</li>
        </ol>
      </div>
    );
  if (hits.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        No matches in this lesson
        {otherCount > 0
          ? `; ${otherCount} in other lessons. Pick one above to open it.`
          : "."}
      </p>
    );
  return (
    <ol className="space-y-1.5">
      {hits.map(({ c, rank }) => {
        const key = `${c.revisionId}:${c.segmentId}`;
        return (
          <li
            key={key}
            className={cn(
              "rounded-[var(--radius)] border p-2.5",
              active === key && "border-primary",
            )}
          >
            <button
              type="button"
              className="w-full text-left"
              onClick={() => onPick(c)}
            >
              <p className="text-sm font-medium tabular-nums">
                #{rank} · {formatTimestamp(c.playback.startMs)}–
                {formatTimestamp(c.playback.endMs)}
                {c.pinned && (
                  <span className="ml-1.5 text-xs font-normal text-primary">
                    pinned
                  </span>
                )}
              </p>
              {c.matchedTerms.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  matched {c.matchedTerms.map((t) => `“${t}”`).join(", ")}
                </p>
              )}
            </button>
            <div className="mt-1.5 flex gap-3 text-xs">
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => onPlay(c)}
              >
                Preview
              </button>
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => onTrim(c)}
              >
                Trim into a clip
              </button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
