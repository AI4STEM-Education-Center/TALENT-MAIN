import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { UsageFilters } from "./usage-filters";
import {
  buildAdminUsageHref,
  getAdminUsage,
  PAGE_SIZE,
  USAGE_KINDS,
  type AdminSearchParams,
} from "@/lib/admin-usage";
import { requireAdminDataPage } from "@/lib/admin-access";
import { canViewAdminData, isAdmin } from "@/lib/roles";
import { MAX_SELECTED_TAGS } from "@/lib/research-annotations";
import { AnnotationCell } from "@/components/admin/annotations/AnnotationCell";
import { LocalTime } from "@/components/ui/local-time";

export default async function AdminUsagePage({
  searchParams,
}: {
  searchParams: Promise<AdminSearchParams>;
}) {
  const session = await requireAdminDataPage();
  const canEdit = canViewAdminData(session.user.role);
  const canManageTags = isAdmin(session.user.role);

  const usage = await getAdminUsage(await searchParams);

  const href = (page: number, studentId = usage.studentId) =>
    buildAdminUsageHref({
      kind: usage.kind,
      q: usage.q,
      classId: usage.classId,
      studentId,
      tagIds: usage.tagIds,
      tagMatch: usage.tagMatch,
      hasDescription: usage.hasDescription,
      page,
    });

  const addTagHref = (tagId: string): string | undefined => {
    const alreadySelected = usage.tagIds.includes(tagId);
    if (!alreadySelected && usage.tagIds.length >= MAX_SELECTED_TAGS) {
      return undefined;
    }
    const nextTagIds = alreadySelected
      ? usage.tagIds
      : [...usage.tagIds, tagId];
    return buildAdminUsageHref({
      kind: usage.kind,
      q: usage.q,
      classId: usage.classId,
      studentId: usage.studentId,
      tagIds: nextTagIds,
      tagMatch: usage.tagMatch,
      hasDescription: usage.hasDescription,
      page: 1,
    });
  };

  const availableTags = usage.tags.map(({ id, name, color }) => ({
    id,
    name,
    color,
  }));

  return (
    <div className="p-4 md:p-6 space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Student usage records</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Quiz results, unfinished quizzes, practice attempts, and recorded
          simulation sessions and learning material views across all classes.
          Simulation and material activity is client-reported and is recorded
          only when research consent allows it. Simulations opened from the
          Simulations library are self-directed and never filed under a class; a
          Course Materials library open is filed under a class only when exactly
          one of the student&apos;s classes shares that material.
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <Link
            href="/admin/students"
            className="text-sm text-primary hover:underline"
          >
            Browse by student timeline
          </Link>
          <Link
            href="/admin/assistant-chats"
            className="text-sm text-primary hover:underline"
          >
            View assistant chat transcripts
          </Link>
          <Link
            href="/admin/resource-engagement"
            className="text-sm text-primary hover:underline"
          >
            View learning resource engagement summary
          </Link>
        </div>
      </div>
      <UsageFilters
        key={`${usage.kind}|${usage.q}`}
        kinds={USAGE_KINDS}
        kind={usage.kind}
        q={usage.q}
        classId={usage.classId}
        studentId={usage.studentId}
        tagIds={usage.tagIds}
        tagMatch={usage.tagMatch}
        hasDescription={usage.hasDescription}
        tags={usage.tags}
        canEdit={canEdit}
        canManageTags={canManageTags}
      />
      {(usage.classId || usage.studentId) && (
        <p className="text-sm text-muted-foreground">
          Showing{" "}
          {usage.studentId
            ? usage.records[0]?.studentName || "selected student"
            : "all students"}
          {usage.classId
            ? ` in ${usage.records[0]?.className || "selected class"}`
            : " across all classes"}
          .
        </p>
      )}
      <Link
        href="/admin/classes"
        className="text-sm text-primary hover:underline"
      >
        Browse usage by class
      </Link>
      <p className="text-sm text-muted-foreground">
        {usage.total} records · page {usage.page} of{" "}
        {Math.max(1, Math.ceil(usage.total / PAGE_SIZE))}
      </p>
      <Card>
        <CardContent className="p-4 overflow-x-auto">
          {usage.records.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">
              No usage records match these filters.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-2">Student</th>
                  <th className="p-2">Class</th>
                  <th className="p-2">Activity</th>
                  <th className="p-2">
                    {usage.kind === "results"
                      ? "Completed"
                      : usage.kind === "materials"
                        ? "Opened"
                        : "Started"}
                  </th>
                  <th className="p-2">Details</th>
                  <th className="p-2 min-w-44 max-w-64">
                    Tags &amp; description
                  </th>
                </tr>
              </thead>
              <tbody>
                {usage.records.map((row) => {
                  const tagLinks: Record<string, string> = {};
                  for (const tag of row.annotation.tags) {
                    const link = addTagHref(tag.id);
                    if (link) tagLinks[tag.id] = link;
                  }
                  return (
                    <tr
                      key={row.id}
                      className="border-b last:border-0 align-top"
                    >
                      <td className="p-2">
                        <Link
                          href={href(1, row.studentId)}
                          className="font-medium text-primary hover:underline"
                        >
                          {row.studentName}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {row.studentEmail}
                        </p>
                        <Link
                          href={`/admin/students/${row.studentId}`}
                          className="text-xs text-primary hover:underline"
                        >
                          Timeline →
                        </Link>
                      </td>
                      <td className="p-2">
                        {row.classHref ? (
                          <Link
                            href={row.classHref}
                            className="text-primary hover:underline"
                          >
                            {row.className}
                          </Link>
                        ) : (
                          row.className
                        )}
                        {row.classNote && (
                          <p className="text-xs text-muted-foreground">
                            {row.classNote}
                          </p>
                        )}
                      </td>
                      <td className="p-2">
                        {row.href ? (
                          <Link
                            href={row.href}
                            className="text-primary hover:underline"
                          >
                            {row.title}
                          </Link>
                        ) : (
                          row.title
                        )}
                        {usage.kind !== "results" && (
                          <p className="text-xs text-muted-foreground">
                            {row.subtitle ?? row.quizName}
                          </p>
                        )}
                      </td>
                      <td className="p-2 whitespace-nowrap">
                        <LocalTime value={row.startedAt} />
                        {usage.kind !== "results" && row.completedAt && (
                          <p className="text-xs text-muted-foreground">
                            Ended <LocalTime value={row.completedAt} />
                          </p>
                        )}
                      </td>
                      <td className="p-2">{row.detail}</td>
                      <td className="p-2 min-w-44 max-w-64">
                        <AnnotationCell
                          targetType={row.annotationTargetType}
                          targetId={row.annotationTargetId}
                          targetLabel={`${row.studentName} — ${row.title}`}
                          annotation={row.annotation}
                          tagLinks={tagLinks}
                          availableTags={availableTags}
                          canEdit={canEdit}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
      <nav aria-label="Usage pagination" className="flex gap-2">
        {usage.page > 1 && (
          <Button variant="outline" asChild>
            <Link href={href(usage.page - 1)}>Previous</Link>
          </Button>
        )}
        {usage.page * PAGE_SIZE < usage.total && (
          <Button variant="outline" asChild>
            <Link href={href(usage.page + 1)}>Next</Link>
          </Button>
        )}
      </nav>
    </div>
  );
}
