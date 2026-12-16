import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Brain } from "lucide-react";
import type { StudentKnowledgeProfile } from "@/lib/knowledge-tracing";

/**
 * Pure, server-renderable display of a student's longitudinal Knowledge Tracing
 * profile (known concepts, struggling concepts, and clash-resolution updates).
 * Shared by per-class student stats and the 360° student timeline.
 */
export function KnowledgeTracingCard({
  ktProfile,
  embedded = false,
}: {
  ktProfile: StudentKnowledgeProfile | null;
  /** When true, omits the outer Card chrome (for rendering inside a collapsible <details>). */
  embedded?: boolean;
}) {
  const body = !ktProfile ? (
    <p className="text-sm text-muted-foreground">
      No Knowledge Tracing profile generated yet. A profile is automatically
      created and updated after each completed quiz or alternative-version
      retake.
    </p>
  ) : (
    <>
      {ktProfile.promptSummary && (
        <p className="text-sm leading-relaxed">{ktProfile.promptSummary}</p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-border p-3 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
            Known Concepts ({ktProfile.knownConcepts.length})
          </h3>
          {ktProfile.knownConcepts.length === 0 ? (
            <p className="text-xs text-muted-foreground">None recorded yet.</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {ktProfile.knownConcepts.map((c) => (
                <li key={c.concept} className="leading-snug">
                  <span className="font-medium text-foreground">
                    {c.concept}
                  </span>
                  {c.topic && (
                    <span className="ml-1 text-muted-foreground">
                      ({c.topic})
                    </span>
                  )}
                  <span className="block text-muted-foreground">
                    {c.evidence}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-border p-3 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
            Unknown / Struggling Concepts ({ktProfile.unknownConcepts.length})
          </h3>
          {ktProfile.unknownConcepts.length === 0 ? (
            <p className="text-xs text-muted-foreground">None recorded yet.</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {ktProfile.unknownConcepts.map((c) => (
                <li key={c.concept} className="leading-snug">
                  <span className="font-medium text-foreground">
                    {c.concept}
                  </span>
                  {c.topic && (
                    <span className="ml-1 text-muted-foreground">
                      ({c.topic})
                    </span>
                  )}
                  <span className="block text-muted-foreground">
                    {c.evidence}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {ktProfile.transitions.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Recent Concept Updates (Retakes &amp; Clash Resolution)
          </h3>
          <ul className="space-y-1 text-xs">
            {ktProfile.transitions.slice(0, 6).map((t) => (
              <li
                key={`${t.concept}-${t.direction}-${t.occurredAt}-${t.quizName}`}
              >
                <span
                  className={
                    t.direction === "upgraded_unknown"
                      ? "font-medium text-emerald-700 dark:text-emerald-400"
                      : "font-medium text-amber-700 dark:text-amber-400"
                  }
                >
                  {t.direction === "upgraded_unknown"
                    ? "↑ Upgraded to Known"
                    : "↓ Downgraded to Unknown"}
                </span>{" "}
                · <span className="font-medium">{t.concept}</span> ({t.quizName}
                , {t.occurredAt.slice(0, 10)}):{" "}
                <span className="text-muted-foreground">{t.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );

  if (embedded) {
    return <div className="space-y-4">{body}</div>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Brain className="size-4 text-primary" /> Knowledge Tracing Profile
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">{body}</CardContent>
    </Card>
  );
}
