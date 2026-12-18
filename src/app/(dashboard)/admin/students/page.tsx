import { requireAdminDataPage } from "@/lib/admin-access";
import { canViewAdminData, isAdmin } from "@/lib/roles";
import {
  describeStudentDirectoryFilters,
  parseStudentDirectoryParams,
} from "@/lib/student-timeline";
import { getAdminStudentDirectory } from "@/lib/student-timeline-server";
import { StudentDirectoryFilters } from "@/components/admin/students/StudentDirectoryFilters";
import { StudentDirectoryTable } from "@/components/admin/students/StudentDirectoryTable";

export default async function AdminStudentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAdminDataPage();
  const canEdit = canViewAdminData(session.user.role);
  const canManageTags = isAdmin(session.user.role);
  const parsed = parseStudentDirectoryParams(await searchParams, {
    strict: false,
  });
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  const params = parsed.value;

  const data = await getAdminStudentDirectory(params);
  const classNames = new Map(data.filters.classes.map((c) => [c.id, c.name]));
  const quizNames = new Map(data.filters.quizzes.map((q) => [q.id, q.name]));
  const tagNames = new Map(data.filters.tags.map((t) => [t.id, t.name]));
  const summary = describeStudentDirectoryFilters(data.params, data.total, {
    classNames,
    quizNames,
    tagNames,
  });

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Student Timeline</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Filter students by participated quizzes and used platform features,
          then open any student to inspect their complete chronological activity
          timeline.
        </p>
      </div>

      <StudentDirectoryFilters
        params={data.params}
        classes={data.filters.classes}
        quizzes={data.filters.quizzes}
        tags={data.filters.tags}
        canEdit={canEdit}
        canManageTags={canManageTags}
      />

      <p className="text-sm font-medium text-foreground">{summary}</p>

      <StudentDirectoryTable
        items={data.items}
        total={data.total}
        page={data.page}
        pageSize={data.pageSize}
        params={data.params}
        availableTags={data.filters.tags}
        canEdit={canEdit}
      />
    </div>
  );
}
