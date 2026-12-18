import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import MaterialUploadForm from "./material-upload";
import Link from "next/link";
import MaterialsList, { MaterialItem } from "./materials-list";
import MaterialImportDialog from "./material-import-dialog";
import MaterialPoolImportDialog from "./material-pool-import-dialog";
import { listClassMaterials } from "@/lib/learning-material";
import { isVideoFeatureEnabled } from "@/lib/video/access";
import { listClassVideos } from "@/lib/video/list";
import { formatTimestamp } from "@/lib/video/core";
import { Clapperboard } from "lucide-react";

export default async function ClassMaterialsPage(props: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  if (!session?.user || session.user.role !== "TEACHER") {
    redirect("/login");
  }

  const [{ id: classId }, teacher] = await Promise.all([
    props.params,
    prisma.teacher.findUnique({
      where: { userId: session.user.id },
    }),
  ]);

  if (!teacher) redirect("/login");

  const cls = await prisma.class.findFirst({
    where: { id: classId, teacherId: teacher.id },
  });

  if (!cls) redirect("/teacher/classes");

  const videosEnabled = isVideoFeatureEnabled();
  const [initialMaterials, materialTags, videos] = await Promise.all([
    listClassMaterials(classId),
    prisma.topic.findMany({
      where: { teacherId: teacher.id, contentType: "MATERIAL" },
      select: { id: true, name: true },
      orderBy: [{ order: "asc" }, { name: "asc" }],
    }),
    videosEnabled ? listClassVideos(classId, teacher.id) : Promise.resolve([]),
  ]);

  return (
    <div className="max-w-5xl p-6">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            Learning Materials
          </h1>
          <p className="text-gray-600">
            Upload and manage AI-processed documents for {cls.name}.
          </p>
        </div>
        <div className="flex items-center gap-x-6">
          <MaterialPoolImportDialog classId={classId} />
          <MaterialImportDialog classId={classId} />
          <Link
            href={`/teacher/classes/${classId}`}
            className="text-sm font-medium text-blue-600 hover:text-blue-500"
          >
            Back to Class
          </Link>
        </div>
      </div>

      <div className="mb-10">
        <MaterialUploadForm classId={classId} />
      </div>

      {videosEnabled && (
        <section
          className="mb-10 rounded-[var(--radius)] border p-4"
          aria-label="YouTube lessons"
        >
          <div className="flex flex-wrap items-center gap-3">
            <Clapperboard
              className="size-5 text-muted-foreground"
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-gray-800 dark:text-foreground">
                YouTube lessons
              </h2>
              <p className="text-sm text-muted-foreground">
                Search every lesson by what is said and shown, mark clips and
                publish them for this class.
              </p>
            </div>
            <Link
              href={`/teacher/classes/${classId}/videos`}
              className="inline-flex h-9 items-center rounded-[var(--radius)] bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              {videos.length ? "Open lesson studio" : "Add a YouTube lesson"}
            </Link>
          </div>
          {videos.length > 0 && (
            <ul className="mt-3 divide-y border-t text-sm">
              {videos.map((v) => (
                <li key={v.id} className="flex items-center gap-3 py-2">
                  <Link
                    href={`/teacher/classes/${classId}/videos/${v.id}`}
                    className="min-w-0 flex-1 truncate font-medium hover:underline"
                  >
                    {v.title}
                  </Link>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {formatTimestamp(v.durationMs)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {v.published
                      ? "Published"
                      : v.latest?.status === "PROCESSING"
                        ? "Analyzing"
                        : "Draft"}
                    {v.dataOrigin === "PILOT_DEMO" ? " · pilot replay" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <h2 className="text-xl font-semibold text-gray-800 mb-4">
        Uploaded Documents
      </h2>

      <MaterialsList
        classId={classId}
        initialMaterials={initialMaterials}
        initialTags={materialTags}
      />
    </div>
  );
}
