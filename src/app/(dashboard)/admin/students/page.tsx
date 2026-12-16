import { requireAdminDataPage } from "@/lib/admin-access";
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
  await requireAdminDataPage();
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
  const summary = describeStudentDirectoryFilters(data.params, data.total, {
    classNames,
    quizNames,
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
      />

      <p className="text-sm font-medium text-foreground">{summary}</p>

      <StudentDirectoryTable
        items={data.items}
        total={data.total}
        page={data.page}
        pageSize={data.pageSize}
        params={data.params}
      />
    </div>
  );
}
