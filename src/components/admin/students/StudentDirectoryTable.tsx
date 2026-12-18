import Link from "next/link";
import {
  Atom,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  Layers,
  MessageSquare,
  MessagesSquare,
  Star,
  Video,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import {
  buildStudentDirectorySearchParams,
  MAX_SELECTED_QUIZZES,
  STUDENT_FEATURE_LABELS,
  type StudentDirectoryItem,
  type StudentDirectoryParams,
  type StudentFeatureKey,
} from "@/lib/student-timeline";
import {
  MAX_SELECTED_TAGS,
  type ResearchTagSummary,
} from "@/lib/research-annotations";
import { AnnotationCell } from "@/components/admin/annotations/AnnotationCell";

const FEATURE_PILLS: Array<{
  key: StudentFeatureKey;
  short: string;
  icon: React.ReactNode;
}> = [
  {
    key: "quiz_completed",
    short: "Quizzes",
    icon: <CheckCircle2 className="size-3" />,
  },
  {
    key: "quiz_in_progress",
    short: "Active",
    icon: <Clock className="size-3" />,
  },
  {
    key: "quiz_alternative",
    short: "Alt/Prac",
    icon: <Layers className="size-3" />,
  },
  { key: "simulation", short: "Sims", icon: <Atom className="size-3" /> },
  {
    key: "material",
    short: "Materials",
    icon: <BookOpen className="size-3" />,
  },
  { key: "replay", short: "Replays", icon: <Video className="size-3" /> },
  { key: "coach", short: "Coach", icon: <MessageSquare className="size-3" /> },
  {
    key: "assistant",
    short: "Assistant",
    icon: <MessagesSquare className="size-3" />,
  },
  { key: "feedback", short: "Feedback", icon: <Star className="size-3" /> },
  {
    key: "survey",
    short: "Surveys",
    icon: <ClipboardList className="size-3" />,
  },
];

function ConsentBadge({
  status,
  supersededAgree,
}: {
  status: "AGREE" | "DECLINE" | "NONE";
  supersededAgree: boolean;
}) {
  if (status === "AGREE") {
    return (
      <Badge variant="success" className="text-[11px]">
        Consented
      </Badge>
    );
  }
  if (status === "DECLINE") {
    return (
      <Badge variant="secondary" className="text-[11px]">
        Declined
      </Badge>
    );
  }
  if (supersededAgree) {
    return (
      <Badge
        variant="outline"
        className="border-amber-500/40 text-[11px] text-amber-700 dark:text-amber-300"
        title="Agreed to an earlier consent form version; no response on the active form yet."
      >
        Prior agree
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-[11px] text-muted-foreground">
      Pending
    </Badge>
  );
}

function addQuizHref(params: StudentDirectoryParams, quizId: string): string {
  const nextIds = params.quizIds.includes(quizId)
    ? params.quizIds
    : [...params.quizIds, quizId].slice(0, MAX_SELECTED_QUIZZES);
  const qs = buildStudentDirectorySearchParams({
    ...params,
    quizIds: nextIds,
    page: 1,
  }).toString();
  return qs ? `/admin/students?${qs}` : "/admin/students";
}

function addTagHref(
  params: StudentDirectoryParams,
  tagId: string,
): string | undefined {
  const alreadySelected = params.tagIds.includes(tagId);
  if (!alreadySelected && params.tagIds.length >= MAX_SELECTED_TAGS) {
    return undefined;
  }
  const nextIds = alreadySelected ? params.tagIds : [...params.tagIds, tagId];
  const qs = buildStudentDirectorySearchParams({
    ...params,
    tagIds: nextIds,
    page: 1,
  }).toString();
  return qs ? `/admin/students?${qs}` : "/admin/students";
}

function buildRowTagLinks(
  params: StudentDirectoryParams,
  tags: readonly { id: string }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const tag of tags) {
    const link = addTagHref(params, tag.id);
    if (link) out[tag.id] = link;
  }
  return out;
}

function pageHref(params: StudentDirectoryParams, page: number): string {
  const qs = buildStudentDirectorySearchParams({ ...params, page }).toString();
  return qs ? `/admin/students?${qs}` : "/admin/students";
}

function FeatureBadges({ item }: { item: StudentDirectoryItem }) {
  const used = FEATURE_PILLS.filter((p) => item.featureCounts[p.key] > 0);
  if (used.length === 0) {
    return (
      <span className="text-xs text-muted-foreground">No recorded usage</span>
    );
  }
  return (
    <div className="flex flex-wrap gap-1">
      {used.map((pill) => (
        <span
          key={pill.key}
          title={`${STUDENT_FEATURE_LABELS[pill.key]}: ${item.featureCounts[pill.key]}`}
          className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground"
        >
          {pill.icon}
          <span>{pill.short}</span>
          <span className="text-muted-foreground">
            {item.featureCounts[pill.key]}
          </span>
        </span>
      ))}
    </div>
  );
}

function DesktopStudentRow({
  item,
  params,
  availableTags,
  canEdit,
}: {
  item: StudentDirectoryItem;
  params: StudentDirectoryParams;
  availableTags: ResearchTagSummary[];
  canEdit: boolean;
}) {
  const tagLinks = buildRowTagLinks(params, item.annotation.tags);
  return (
    <tr className="border-b last:border-0 align-top hover:bg-muted/20">
      <td className="sticky left-0 z-10 bg-card p-3 min-w-52">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link
            href={`/admin/students/${item.studentId}`}
            className="font-medium text-primary hover:underline"
          >
            {item.name}
          </Link>
          <ConsentBadge
            status={item.consentStatus}
            supersededAgree={item.consentSupersededAgree}
          />
        </div>
        <p className="text-xs text-muted-foreground truncate max-w-60">
          {item.email}
        </p>
        <div className="mt-0.5 flex flex-wrap gap-2 text-[11px] font-mono text-muted-foreground">
          {item.ugaId && <span>811: {item.ugaId}</span>}
          {item.ugaIdAmbiguous && (
            <span title="Multiple roster IDs matched">811: ambiguous</span>
          )}
          {item.studyCode && <span>{item.studyCode}</span>}
        </div>
      </td>

      <td className="p-3 min-w-36">
        {item.classes.length === 0 ? (
          <span className="text-xs text-muted-foreground">None</span>
        ) : (
          <div className="flex flex-wrap gap-1">
            {item.classes.map((cls) => (
              <Badge
                key={cls.id}
                variant="outline"
                className="text-[11px] font-normal"
              >
                {cls.name}
              </Badge>
            ))}
          </div>
        )}
      </td>

      <td className="p-3 min-w-44">
        {item.participatedQuizCount === 0 ? (
          <span className="text-xs text-muted-foreground">None yet</span>
        ) : (
          <div className="flex flex-wrap gap-1">
            {item.participatedQuizzes.map((quiz) => {
              const matched = params.quizIds.includes(quiz.id);
              const atQuizLimit =
                !matched && params.quizIds.length >= MAX_SELECTED_QUIZZES;
              if (atQuizLimit) {
                return (
                  <span
                    key={quiz.id}
                    title={`Maximum of ${MAX_SELECTED_QUIZZES} quiz filters reached`}
                    className="rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground/70"
                  >
                    {quiz.name}
                  </span>
                );
              }
              return (
                <Link
                  key={quiz.id}
                  href={addQuizHref(params, quiz.id)}
                  title={`Filter by quiz: ${quiz.name}`}
                  className={
                    matched
                      ? "rounded border border-primary/50 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
                      : "rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  }
                >
                  {quiz.name}
                </Link>
              );
            })}
            {item.participatedQuizCount > item.participatedQuizzes.length && (
              <span className="px-1 py-0.5 text-[11px] text-muted-foreground">
                +{item.participatedQuizCount - item.participatedQuizzes.length}{" "}
                more
              </span>
            )}
          </div>
        )}
      </td>

      <td className="p-3 min-w-56">
        <FeatureBadges item={item} />
      </td>

      <td className="p-3 min-w-44 max-w-64">
        <AnnotationCell
          targetType="STUDENT"
          targetId={item.studentId}
          targetLabel={item.name}
          annotation={item.annotation}
          tagLinks={tagLinks}
          availableTags={availableTags}
          canEdit={canEdit}
        />
      </td>

      <td className="p-3 whitespace-nowrap text-xs text-muted-foreground">
        {item.lastActiveAt ? <LocalTime value={item.lastActiveAt} /> : "—"}
      </td>

      <td className="p-3 text-right whitespace-nowrap">
        <Button size="sm" variant="outline" asChild>
          <Link href={`/admin/students/${item.studentId}`}>
            Timeline <ChevronRight className="size-3.5" />
          </Link>
        </Button>
      </td>
    </tr>
  );
}

function MobileStudentCard({
  item,
  params,
  availableTags,
  canEdit,
}: {
  item: StudentDirectoryItem;
  params: StudentDirectoryParams;
  availableTags: ResearchTagSummary[];
  canEdit: boolean;
}) {
  const tagLinks = buildRowTagLinks(params, item.annotation.tags);
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                href={`/admin/students/${item.studentId}`}
                className="font-semibold text-primary hover:underline"
              >
                {item.name}
              </Link>
              <ConsentBadge
                status={item.consentStatus}
                supersededAgree={item.consentSupersededAgree}
              />
            </div>
            <p className="text-xs text-muted-foreground truncate">
              {item.email}
            </p>
            {(item.ugaId || item.studyCode) && (
              <p className="text-[11px] font-mono text-muted-foreground">
                {[item.ugaId ? `811: ${item.ugaId}` : null, item.studyCode]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          <Button size="sm" variant="outline" asChild>
            <Link href={`/admin/students/${item.studentId}`}>Timeline</Link>
          </Button>
        </div>
        {item.classes.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {item.classes.map((cls) => (
              <Badge key={cls.id} variant="outline" className="text-[11px]">
                {cls.name}
              </Badge>
            ))}
          </div>
        )}
        <FeatureBadges item={item} />
        <div className="border-t pt-2">
          <AnnotationCell
            targetType="STUDENT"
            targetId={item.studentId}
            targetLabel={item.name}
            annotation={item.annotation}
            tagLinks={tagLinks}
            availableTags={availableTags}
            canEdit={canEdit}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Last active:{" "}
          {item.lastActiveAt ? <LocalTime value={item.lastActiveAt} /> : "—"}
        </p>
      </CardContent>
    </Card>
  );
}

function hasActiveStudentDirectoryFilters(
  params: StudentDirectoryParams,
): boolean {
  return Boolean(
    params.q ||
    params.classId ||
    params.quizIds.length > 0 ||
    params.features.length > 0 ||
    params.tagIds.length > 0 ||
    params.hasDescription ||
    params.consent !== "all" ||
    params.excludePromptExempt,
  );
}

export function StudentDirectoryTable({
  items,
  total,
  page,
  pageSize,
  params,
  availableTags,
  canEdit,
}: {
  items: StudentDirectoryItem[];
  total: number;
  page: number;
  pageSize: number;
  params: StudentDirectoryParams;
  availableTags: ResearchTagSummary[];
  canEdit: boolean;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);

  const hasActiveFilters = hasActiveStudentDirectoryFilters(params);

  if (items.length === 0) {
    if (total > 0) {
      return (
        <Card>
          <CardContent className="py-10 text-center space-y-2">
            <p className="text-sm font-medium">
              Page {page} is beyond the last page ({totalPages}).
            </p>
            <Button variant="outline" size="sm" asChild className="mt-2">
              <Link href={pageHref(params, 1)}>Go to page 1</Link>
            </Button>
          </CardContent>
        </Card>
      );
    }
    return (
      <Card>
        <CardContent className="py-10 text-center space-y-2">
          <p className="text-sm font-medium">
            {hasActiveFilters
              ? "No students match these filters."
              : "No students found yet."}
          </p>
          {hasActiveFilters && (
            <>
              <p className="text-xs text-muted-foreground">
                Try switching quiz, feature, or tag match modes from
                &ldquo;All&rdquo; to &ldquo;Any&rdquo;, or clear some filters.
              </p>
              <Button variant="outline" size="sm" asChild className="mt-2">
                <Link href="/admin/students">Reset filters</Link>
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Showing {start}–{end} of {total} {total === 1 ? "student" : "students"}{" "}
        · page {page} of {totalPages}
      </p>

      <Card className="hidden md:block">
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/30 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="sticky left-0 z-10 bg-card p-3 font-medium">
                  Student
                </th>
                <th className="p-3 font-medium">Classes</th>
                <th className="p-3 font-medium">Participated quizzes</th>
                <th className="p-3 font-medium">Used features</th>
                <th className="p-3 font-medium min-w-44 max-w-64">
                  Tags &amp; description
                </th>
                <th className="p-3 font-medium whitespace-nowrap">
                  Last active
                </th>
                <th className="p-3 font-medium text-right">Timeline</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <DesktopStudentRow
                  key={item.studentId}
                  item={item}
                  params={params}
                  availableTags={availableTags}
                  canEdit={canEdit}
                />
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="space-y-3 md:hidden">
        {items.map((item) => (
          <MobileStudentCard
            key={item.studentId}
            item={item}
            params={params}
            availableTags={availableTags}
            canEdit={canEdit}
          />
        ))}
      </div>

      {totalPages > 1 && (
        <nav
          aria-label="Student directory pagination"
          className="flex items-center gap-2"
        >
          {page > 1 && (
            <Button variant="outline" size="sm" asChild>
              <Link href={pageHref(params, page - 1)}>Previous</Link>
            </Button>
          )}
          {page < totalPages && (
            <Button variant="outline" size="sm" asChild>
              <Link href={pageHref(params, page + 1)}>Next</Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  );
}
