import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isVideoFeatureEnabled } from "@/lib/video/access";
import { formatTimestamp } from "@/lib/video/core";

/** Admin overview: every YouTube lesson, its classes, publication and import state. */
export default async function AdminVideosPage() {
  if (!isVideoFeatureEnabled()) notFound();
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") redirect("/login");
  const [materials, jobs] = await Promise.all([
    prisma.learningMaterial.findMany({
      where: { sourceType: "YOUTUBE" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        teacher: {
          select: { user: { select: { firstName: true, lastName: true } } },
        },
        classLinks: { select: { class: { select: { id: true, name: true } } } },
        video: {
          select: {
            youtubeId: true,
            durationMs: true,
            dataOrigin: true,
            availability: true,
            publishedRevisionId: true,
          },
        },
      },
    }),
    prisma.videoImport.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  return (
    <div className="max-w-6xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl">Lesson videos</h1>
        <p className="text-sm text-muted-foreground">
          YouTube lessons across all classes. Open one in a class context to
          review evidence, clips and publication.
        </p>
      </div>
      <p className="text-sm">
        Imports:{" "}
        {jobs.length === 0
          ? "none"
          : jobs
              .map((j) => `${j._count._all} ${j.status.toLowerCase()}`)
              .join(" · ")}
      </p>
      <div className="overflow-x-auto rounded-[var(--radius)] border">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="p-2.5">Lesson</th>
              <th className="p-2.5">Owner</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5">Open in class</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {materials.map((m) => (
              <tr key={m.id}>
                <td className="p-2.5">
                  <p className="font-medium">{m.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {m.video?.youtubeId} ·{" "}
                    {formatTimestamp(m.video?.durationMs ?? 0)}
                    {m.video?.dataOrigin === "PILOT_DEMO" &&
                      " · pilot replay data"}
                  </p>
                </td>
                <td className="p-2.5">
                  {m.teacher
                    ? `${m.teacher.user.firstName} ${m.teacher.user.lastName}`
                    : "—"}
                </td>
                <td className="p-2.5">
                  {m.video?.publishedRevisionId ? "Published" : "Draft"}
                  {m.video?.availability &&
                    m.video.availability !== "AVAILABLE" &&
                    ` · ${m.video.availability.toLowerCase()}`}
                </td>
                <td className="space-x-3 p-2.5">
                  {m.classLinks.map((l) => (
                    <Link
                      key={l.class.id}
                      className="text-primary hover:underline"
                      href={`/admin/videos/${l.class.id}/${m.id}`}
                    >
                      {l.class.name}
                    </Link>
                  ))}
                </td>
              </tr>
            ))}
            {materials.length === 0 && (
              <tr>
                <td
                  colSpan={4}
                  className="p-6 text-center text-muted-foreground"
                >
                  No YouTube lessons yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
