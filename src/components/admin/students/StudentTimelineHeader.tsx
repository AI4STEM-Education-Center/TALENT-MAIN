import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Brain,
  ClipboardCheck,
  FileDown,
  Info,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { KnowledgeTracingCard } from "@/components/stats/KnowledgeTracingCard";
import { formatDurationMs } from "@/lib/simulation-stats";
import { formatOffset } from "@/lib/session-recording";
import type { StudentKnowledgeProfile } from "@/lib/knowledge-tracing";
import type { StudentTimelineProfile } from "@/lib/student-timeline";
import type { ResearchTagSummary } from "@/lib/research-annotations";
import { AnnotationCell } from "@/components/admin/annotations/AnnotationCell";

function KpiTile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <Card>
      <CardContent className="p-3.5">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        <p className="mt-1 text-xl font-bold tabular-nums">{value}</p>
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
      </CardContent>
    </Card>
  );
}

function ConsentStatusBadge({
  consent,
}: {
  consent: StudentTimelineProfile["consent"];
}) {
  const versionSuffix = consent.activeFormVersion
    ? ` (v${consent.activeFormVersion})`
    : "";
  if (consent.status === "AGREE") {
    return <Badge variant="success">IRB Consent: Agreed{versionSuffix}</Badge>;
  }
  if (consent.status === "DECLINE") {
    return (
      <Badge variant="secondary">IRB Consent: Declined{versionSuffix}</Badge>
    );
  }
  if (consent.supersededAgree) {
    return (
      <Badge
        variant="outline"
        className="border-amber-500/40 text-amber-700 dark:text-amber-300"
      >
        IRB Consent: Pending (agreed to prior form)
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-muted-foreground">
      IRB Consent: No response
    </Badge>
  );
}

function StudentIdentitySection({
  profile,
}: {
  profile: StudentTimelineProfile;
}) {
  const { consent } = profile;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-bold tracking-tight">{profile.name}</h1>
        <ConsentStatusBadge consent={consent} />
        {profile.allClassesResearchExcluded && (
          <Badge variant="outline" className="text-muted-foreground">
            Prompt-exempt class(es)
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        {profile.email && <span>{profile.email}</span>}
        {profile.username && <span>@{profile.username}</span>}
        {profile.ugaId && (
          <span className="font-mono text-xs">811 ID: {profile.ugaId}</span>
        )}
        {profile.ugaIdAmbiguous && (
          <span className="font-mono text-xs text-amber-700 dark:text-amber-400">
            811 ID: multiple roster matches
          </span>
        )}
        {profile.studyCode && (
          <span className="font-mono text-xs">
            Study code: {profile.studyCode}
          </span>
        )}
        {profile.createdAt && (
          <span className="text-xs">
            Account created{" "}
            <LocalTime value={profile.createdAt} format="date" />
          </span>
        )}
      </div>

      {!profile.isDeletedAccount && consent.status !== "AGREE" && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Info className="size-3.5 shrink-0" />
          Research consent is not currently agreed on the active form —
          simulations, learning material views, and session replays are not
          recorded without active consent.
        </p>
      )}

      {profile.classes.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-xs font-medium text-muted-foreground">
            Enrolled classes:
          </span>
          {profile.classes.map((cls) => (
            <Link
              key={cls.id}
              href={`/admin/classes/${cls.id}/students/${profile.studentId}/stats`}
              className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium text-primary hover:bg-accent hover:underline"
            >
              {cls.name}
              {cls.disabled && (
                <span className="text-muted-foreground">(paused)</span>
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function StudentKpiStrip({ kpis }: { kpis: StudentTimelineProfile["kpis"] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      <KpiTile
        label="Quizzes"
        value={String(kpis.quizzesCompleted)}
        sub={
          kpis.avgQuizScore !== null
            ? `Avg ${kpis.avgQuizScore}% · ${kpis.alternativeAttempts} alt/prac`
            : `${kpis.alternativeAttempts} alt/prac`
        }
      />
      <KpiTile
        label="Simulations"
        value={String(kpis.simulationSessions)}
        sub={
          kpis.simulationActiveMs > 0
            ? `${formatDurationMs(kpis.simulationActiveMs)} active`
            : "No active time"
        }
      />
      <KpiTile
        label="Materials"
        value={String(kpis.materialSessions)}
        sub={
          kpis.materialActiveMs > 0
            ? `${formatDurationMs(kpis.materialActiveMs)} active`
            : "No active time"
        }
      />
      <KpiTile
        label="Replays"
        value={String(kpis.sessionRecordings)}
        sub={
          kpis.recordingDurationMs > 0
            ? `${formatOffset(kpis.recordingDurationMs)} recorded`
            : "None recorded"
        }
      />
      <KpiTile
        label="Coach & Chat"
        value={String(kpis.coachSessions + kpis.assistantConversations)}
        sub={`${kpis.coachSessions} coach · ${kpis.assistantConversations} assistant`}
      />
      <KpiTile
        label="Timeline total"
        value={String(kpis.totalEvents)}
        sub={`${kpis.feedbackCount} feedback · ${kpis.surveyCount} surveys`}
      />
    </div>
  );
}

function StudentQuizProgressDetails({
  quizProgress,
}: {
  quizProgress: StudentTimelineProfile["quizProgress"];
}) {
  if (quizProgress.length === 0) return null;
  return (
    <details className="rounded-lg border bg-card">
      <summary className="flex cursor-pointer select-none items-center gap-2 px-4 py-3 text-sm font-medium hover:bg-muted/30">
        <ClipboardCheck className="size-4 text-primary" />
        <span>Current Quiz Progress &amp; Manual Grades</span>
        <span className="ml-auto text-xs font-normal text-muted-foreground">
          {quizProgress.length} {quizProgress.length === 1 ? "quiz" : "quizzes"}
        </span>
      </summary>
      <div className="overflow-x-auto border-t p-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th className="py-1.5 pr-3 font-medium">Class</th>
              <th className="py-1.5 px-3 font-medium">Quiz</th>
              <th className="py-1.5 px-3 font-medium">Status</th>
              <th className="py-1.5 px-3 font-medium text-right">Best score</th>
              <th className="py-1.5 pl-3 font-medium text-right">
                Manual grade
              </th>
            </tr>
          </thead>
          <tbody>
            {quizProgress.map((row) => (
              <tr
                key={`${row.classId}-${row.quizId}`}
                className="border-b last:border-0"
              >
                <td className="py-1.5 pr-3 text-xs text-muted-foreground">
                  {row.className}
                </td>
                <td className="py-1.5 px-3 font-medium">{row.quizName}</td>
                <td className="py-1.5 px-3 text-xs text-muted-foreground">
                  {row.status.replaceAll("_", " ")}
                </td>
                <td className="py-1.5 px-3 text-right tabular-nums">
                  {row.bestScore !== null
                    ? `${Math.round(row.bestScore * 10) / 10}%`
                    : "—"}
                </td>
                <td className="py-1.5 pl-3 text-right tabular-nums">
                  {row.manualGrade !== null
                    ? `${Math.round(row.manualGrade * 10) / 10}%`
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function StudentTimelineHeader({
  profile,
  ktProfile,
  availableTags,
  canEdit,
}: {
  profile: StudentTimelineProfile;
  ktProfile: StudentKnowledgeProfile | null;
  availableTags: ResearchTagSummary[];
  canEdit: boolean;
}) {
  const { kpis, consent } = profile;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/admin/students">
            <ArrowLeft className="size-4" /> All students
          </Link>
        </Button>
        {consent.latestRecordId && (
          <Button variant="outline" size="sm" asChild>
            <a
              href={`/api/admin/consent/${consent.latestRecordId}/pdf`}
              target="_blank"
              rel="noreferrer"
            >
              <FileDown className="size-3.5" /> Consent PDF
            </a>
          </Button>
        )}
      </div>

      {profile.isDeletedAccount && (
        <div
          role="note"
          className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">
              Deleted student account — showing retained archival records
            </p>
            <p className="text-xs opacity-90">
              Session recordings, class enrollments, and unlinked consent or
              survey rows are not available after account deletion.
              {!profile.userId &&
                " User-keyed assistant chats, feedback, and messages could not be verified without an archived user link."}
            </p>
          </div>
        </div>
      )}

      <StudentIdentitySection profile={profile} />

      <AnnotationCell
        variant="header"
        skipRouterRefresh
        targetType="STUDENT"
        targetId={profile.studentId}
        targetLabel={profile.name}
        annotation={profile.annotation}
        tagHrefPrefix="/admin/students?tagId="
        availableTags={availableTags}
        canEdit={canEdit}
      />

      <StudentKpiStrip kpis={kpis} />

      <details className="rounded-lg border bg-card">
        <summary className="flex cursor-pointer select-none items-center gap-2 px-4 py-3 text-sm font-medium hover:bg-muted/30">
          <Brain className="size-4 text-primary" />
          <span>Knowledge Tracing Profile</span>
          <span className="ml-auto text-xs font-normal text-muted-foreground">
            {ktProfile
              ? `${ktProfile.knownConcepts.length} known · ${ktProfile.unknownConcepts.length} struggling`
              : "Not generated yet"}
          </span>
        </summary>
        <div className="border-t p-4">
          <KnowledgeTracingCard ktProfile={ktProfile} embedded />
        </div>
      </details>

      <StudentQuizProgressDetails quizProgress={profile.quizProgress} />
    </div>
  );
}
