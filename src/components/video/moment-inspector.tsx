"use client";

import { useState } from "react";
import {
  Bot,
  Eye,
  FileSearch,
  Loader2,
  MessageSquareQuote,
  Play,
  Scissors,
  Trash2,
  Users,
} from "lucide-react";
import { formatTimestamp } from "@/lib/video/core";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { conceptColor } from "./concept-color";

export type InspectorCue = {
  id: string;
  ordinal: number;
  startMs: number;
  endMs: number;
  transcript: string;
  transcriptOrigin: string;
  frameSeconds: number[];
  visualNotes: string;
  onScreenText: string[];
  description: string;
  concepts: string[];
};
export type InspectorAnnotation = {
  id: string;
  cueId: string | null;
  classId: string | null;
  kind: string;
  field: string | null;
  body: string;
  startMs: number;
  endMs: number;
  visibility: string;
  author: string;
};
export type MatchExplanation = {
  rank: number;
  matchedTerms: string[];
  ranks: { lexical?: number; text?: number; media?: number };
  rerankPosition: number | null;
  support: { status: string; evidence?: string } | null;
  viaTeacherNote: boolean;
};

const ORIGIN_LABEL: Record<string, string> = {
  CAPTIONS: "Creator captions",
  AUTO_CAPTIONS: "Automatic captions",
  ASR: "Local speech recognition",
  TEACHER: "Teacher transcript",
  NONE: "No speech",
};

const KIND_LABEL: Record<string, string> = {
  NOTE: "Note",
  CORRECTION: "Correction",
  SYNONYM: "Search synonyms",
  EXCLUDE: "Excluded",
};

function highlight(text: string, terms: string[]) {
  if (!terms.length) return text;
  const stems = terms
    .map((t) => t.replace(/[^a-z0-9]/gi, ""))
    .filter((t) => t.length > 1);
  if (!stems.length) return text;
  const re = new RegExp(
    `\\b(${stems.map((s) => s.slice(0, Math.max(3, s.length - 2))).join("|")})\\w*`,
    "gi",
  );
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push(
      <mark
        key={m.index}
        className="rounded-[2px] bg-yellow-200/80 px-0.5 text-inherit dark:bg-yellow-500/30"
      >
        {m[0]}
      </mark>,
    );
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}

/** Split "12s: …" style observations into timestamped lines when present. */
function visualLines(notes: string): { s: number | null; text: string }[] {
  const parts = notes
    .split(/(?:^|\s)(?=(?:At\s)?\d{1,4}s[:,])/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.map((p) => {
    const m = /^(?:At\s)?(\d{1,4})s[:,]\s*/.exec(p);
    return m
      ? { s: Number(m[1]), text: p.slice(m[0].length) }
      : { s: null, text: p };
  });
}

export function MomentInspector({
  cue,
  annotations,
  match,
  canEdit,
  saving,
  onPlay,
  onSeek,
  onSelectRange,
  onAdd,
  onDelete,
}: {
  cue: InspectorCue | null;
  annotations: InspectorAnnotation[];
  match: MatchExplanation | null;
  canEdit: boolean;
  saving: boolean;
  onPlay: (startMs: number, endMs: number) => void;
  onSeek: (ms: number) => void;
  onSelectRange: (startMs: number, endMs: number) => void;
  onAdd: (a: {
    kind: string;
    field: string | null;
    body: string;
    visibility: "STAFF" | "STUDENT";
    shared: boolean;
  }) => Promise<boolean>;
  onDelete: (id: string) => void;
}) {
  const [kind, setKind] = useState("NOTE");
  const [field, setField] = useState("description");
  const [body, setBody] = useState("");
  const [visibility, setVisibility] = useState<"STAFF" | "STUDENT">("STAFF");
  const [shared, setShared] = useState(false);

  if (!cue)
    return (
      <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-[var(--radius)] border border-dashed p-8 text-center text-sm text-muted-foreground">
        <FileSearch className="size-5" aria-hidden />
        Select a moment on the timeline, or a match, to see what is said, what
        is on screen and why it was found.
      </div>
    );

  const mine = annotations.filter(
    (a) =>
      a.cueId === cue.id || (a.startMs < cue.endMs && cue.startMs < a.endMs),
  );
  const correctionFor = (f: string) =>
    mine.filter((a) => a.kind === "CORRECTION" && a.field === f).at(-1);
  const lines = visualLines(cue.visualNotes);
  const terms = match?.matchedTerms ?? [];

  const section =
    "space-y-2 border-t border-border pt-3 first:border-t-0 first:pt-0";
  const heading =
    "flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

  return (
    <div
      className="viz-root grid gap-x-8 gap-y-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]"
      aria-live="polite"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base tabular-nums">
            {formatTimestamp(cue.startMs)}–{formatTimestamp(cue.endMs)}
          </h3>
          <span className="text-xs text-muted-foreground">
            Moment {cue.ordinal + 1}
          </span>
          <div className="ml-auto flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onPlay(cue.startMs, cue.endMs)}
            >
              <Play className="size-3.5" /> Play moment
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onSelectRange(cue.startMs, cue.endMs)}
            >
              <Scissors className="size-3.5" /> Start a clip here
            </Button>
          </div>
        </div>

        {match && (
          <div className="rounded-[var(--radius)] border border-primary/40 bg-accent/60 p-3 text-sm">
            <p className="font-medium text-accent-foreground">
              Why match {match.rank} was found
            </p>
            <ul className="mt-1.5 space-y-1 text-[13px] text-foreground/90">
              {match.ranks.lexical && (
                <li>
                  <span className="font-medium">Words</span> ranked #
                  {match.ranks.lexical}
                  {terms.length > 0 && (
                    <> · matched {terms.map((t) => `“${t}”`).join(", ")}</>
                  )}
                  {match.viaTeacherNote && " · via a teacher note"}
                </li>
              )}
              {match.ranks.text && (
                <li>
                  <span className="font-medium">
                    Meaning of the description
                  </span>{" "}
                  ranked #{match.ranks.text}
                </li>
              )}
              {match.ranks.media && (
                <li>
                  <span className="font-medium">Picture and sound</span> ranked
                  #{match.ranks.media}
                </li>
              )}
              {match.rerankPosition && (
                <li>
                  <span className="font-medium">Local Qwen4</span> placed it #
                  {match.rerankPosition} after reading the descriptions
                </li>
              )}
              {match.support?.status === "supported" && (
                <li>
                  <span className="font-medium">Support check passed</span>
                  {match.support.evidence ? (
                    <> · “{match.support.evidence}”</>
                  ) : null}
                </li>
              )}
              {match.support?.status === "unsupported" && (
                <li className="text-destructive">
                  Support check: the description doesn’t clearly answer the
                  request.
                </li>
              )}
            </ul>
          </div>
        )}

        <section className={section} aria-label="What is said">
          <h4 className={heading}>
            <MessageSquareQuote className="size-3.5" aria-hidden /> Said
            <span className="font-normal normal-case tracking-normal">
              · {ORIGIN_LABEL[cue.transcriptOrigin] ?? cue.transcriptOrigin}
            </span>
          </h4>
          <blockquote
            className="border-l-2 pl-3 text-[15px] leading-relaxed"
            style={{ borderColor: "var(--viz-series-1, #2a78d6)" }}
          >
            {cue.transcript ? (
              highlight(cue.transcript, terms)
            ) : (
              <span className="text-muted-foreground">
                No speech in this moment.
              </span>
            )}
          </blockquote>
          {correctionFor("transcript") && (
            <p className="text-sm">
              <span className="font-medium">Teacher correction:</span>{" "}
              {correctionFor("transcript")!.body}
            </p>
          )}
        </section>

        <section className={section} aria-label="What is visible">
          <h4 className={heading}>
            <Eye className="size-3.5" aria-hidden /> Visible
            <span className="font-normal normal-case tracking-normal">
              · literal observations, frames every 2 s
            </span>
          </h4>
          {cue.onScreenText.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {cue.onScreenText.map((t) => (
                <code
                  key={t}
                  className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[12px]"
                >
                  {t}
                </code>
              ))}
            </div>
          )}
          <ol className="space-y-1 text-sm">
            {lines.map((l, i) => (
              // eslint-disable-next-line react/no-array-index-key -- observation lines have no id
              <li key={i} className="flex gap-2">
                {l.s !== null ? (
                  <button
                    type="button"
                    className="shrink-0 rounded-sm px-1 font-mono text-[12px] tabular-nums text-primary hover:bg-accent"
                    onClick={() => onSeek(l.s! * 1000)}
                    aria-label={`Seek to ${formatTimestamp(l.s * 1000)}`}
                  >
                    {formatTimestamp(l.s * 1000)}
                  </button>
                ) : null}
                <span>{highlight(l.text, terms)}</span>
              </li>
            ))}
          </ol>
          {correctionFor("visual") && (
            <p className="text-sm">
              <span className="font-medium">Teacher correction:</span>{" "}
              {correctionFor("visual")!.body}
            </p>
          )}
        </section>

        <section className={section} aria-label="AI description">
          <h4 className={heading}>
            <Bot className="size-3.5" aria-hidden /> AI description
            <span className="font-normal normal-case tracking-normal">
              · machine output, review before students see it
            </span>
          </h4>
          {correctionFor("description") ? (
            <>
              <p className="text-sm leading-relaxed">
                {correctionFor("description")!.body}
              </p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  Original machine description
                </summary>
                <p className="mt-1 leading-relaxed">{cue.description}</p>
              </details>
            </>
          ) : (
            <p className="text-sm leading-relaxed">
              {highlight(cue.description, terms)}
            </p>
          )}
          {cue.concepts.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {cue.concepts.map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[11px]"
                  style={{ borderColor: conceptColor(c) }}
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ background: conceptColor(c) }}
                  />
                  {c}
                </span>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="space-y-4">
        <section className={section} aria-label="Evidence">
          <h4 className={heading}>Evidence</h4>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-muted-foreground">Frames</dt>
            <dd className="flex flex-wrap gap-1">
              {cue.frameSeconds.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="rounded-sm border px-1 font-mono text-[11px] tabular-nums hover:bg-accent"
                  onClick={() => onSeek(s * 1000)}
                >
                  {formatTimestamp(s * 1000)}
                </button>
              ))}
              {cue.frameSeconds.length === 0 && (
                <span className="text-muted-foreground">none sampled</span>
              )}
            </dd>
            <dt className="text-muted-foreground">Speech</dt>
            <dd>
              {ORIGIN_LABEL[cue.transcriptOrigin] ?? cue.transcriptOrigin}
            </dd>
            <dt className="text-muted-foreground">Search window</dt>
            <dd className="tabular-nums">
              {formatTimestamp(cue.startMs)}–
              {formatTimestamp(
                Math.min(cue.startMs + 20_000, cue.endMs + 10_000),
              )}{" "}
              (20 s, every 10 s)
            </dd>
          </dl>
        </section>

        <section className={section} aria-label="Teacher notes">
          <h4 className={heading}>
            <Users className="size-3.5" aria-hidden /> Teacher notes
          </h4>
          {mine.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No notes on this moment yet.
            </p>
          )}
          <ul className="space-y-2">
            {mine.map((a) => (
              <li
                key={a.id}
                className="group rounded-[var(--radius)] border p-2.5 text-sm"
              >
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="font-semibold uppercase tracking-wide text-foreground">
                    {KIND_LABEL[a.kind] ?? a.kind}
                    {a.field ? ` · ${a.field}` : ""}
                  </span>
                  <span>
                    {a.visibility === "STUDENT"
                      ? "Students see this"
                      : "Staff only"}
                  </span>
                  <span>· {a.classId ? "this class" : "all classes"}</span>
                  <span>· {a.author}</span>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => onDelete(a.id)}
                      className="ml-auto rounded-sm p-1 opacity-60 hover:bg-destructive/10 hover:text-destructive hover:opacity-100 focus-visible:opacity-100"
                      aria-label="Delete note"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
                {a.body ? (
                  <p>{a.body}</p>
                ) : (
                  <p className="text-muted-foreground">
                    This range is excluded from suggestions.
                  </p>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <form
              className="space-y-2 rounded-[var(--radius)] border bg-muted/40 p-3"
              onSubmit={async (e) => {
                e.preventDefault();
                const ok = await onAdd({
                  kind,
                  field: kind === "CORRECTION" ? field : null,
                  body,
                  visibility: kind === "NOTE" ? visibility : "STAFF",
                  shared,
                });
                if (ok) setBody("");
              }}
            >
              <div
                className="flex flex-wrap gap-1"
                role="radiogroup"
                aria-label="Kind of note"
              >
                {Object.entries(KIND_LABEL).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    onClick={() => setKind(k)}
                    className={cn(
                      "rounded-sm border px-2 py-1 text-xs",
                      kind === k
                        ? "border-foreground bg-foreground text-background"
                        : "bg-background hover:bg-accent",
                    )}
                  >
                    {k === "EXCLUDE" ? "Exclude" : label}
                  </button>
                ))}
              </div>
              {kind === "CORRECTION" && (
                <label className="flex items-center gap-2 text-xs">
                  Replaces the
                  <select
                    value={field}
                    onChange={(e) => setField(e.target.value)}
                    className="rounded-sm border bg-background px-1.5 py-1 text-xs"
                  >
                    <option value="description">
                      AI description (re-indexes search)
                    </option>
                    <option value="transcript">transcript</option>
                    <option value="visual">visual notes</option>
                  </select>
                </label>
              )}
              {kind !== "EXCLUDE" ? (
                <Textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={kind === "SYNONYM" ? 2 : 3}
                  placeholder={
                    kind === "SYNONYM"
                      ? "Words your class uses for this, e.g. lazy susan, swivel stool"
                      : kind === "CORRECTION"
                        ? "The corrected text. The original machine output is kept."
                        : "What should a student or colleague notice here?"
                  }
                  aria-label="Note text"
                  className="text-sm"
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Hides {formatTimestamp(cue.startMs)}–
                  {formatTimestamp(cue.endMs)} from automatic suggestions.
                  Manual clips and full playback still work.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                {kind === "NOTE" && (
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={visibility === "STUDENT"}
                      onChange={(e) =>
                        setVisibility(e.target.checked ? "STUDENT" : "STAFF")
                      }
                    />
                    Students can see it
                  </label>
                )}
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={shared}
                    onChange={(e) => setShared(e.target.checked)}
                  />
                  Apply to every class with this video
                </label>
                <Button
                  type="submit"
                  size="sm"
                  className="ml-auto"
                  disabled={saving || (kind !== "EXCLUDE" && !body.trim())}
                >
                  {saving && <Loader2 className="size-3.5 animate-spin" />} Save
                </Button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
