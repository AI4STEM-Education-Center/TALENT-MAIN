import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { isVideoFeatureEnabled } from "@/lib/video/access";
import { loadStudioPage } from "@/lib/video/studio-page";
import { VideoStudio } from "@/components/video/video-studio";

/** Authorized administrators use the same studio, in the context of one class. */
export default async function AdminVideoStudioPage(props: {
  params: Promise<{ classId: string; materialId: string }>;
}) {
  if (!isVideoFeatureEnabled()) notFound();
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") redirect("/login");
  const { classId, materialId } = await props.params;
  const page = await loadStudioPage(
    { id: session.user.id, role: "ADMIN" },
    classId,
    materialId,
  );
  if (!page) notFound();
  return (
    <VideoStudio
      key={materialId}
      classId={classId}
      className={page.cls.name}
      backHref="/admin/videos"
      basePath={`/admin/videos/${classId}`}
      initialData={page.studio}
      initialVideos={page.videos}
      topics={page.topics}
      viewerRole="ADMIN"
    />
  );
}
