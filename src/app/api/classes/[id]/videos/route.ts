import { listClassVideos } from "@/lib/video/list";
import { getStaffClass } from "@/lib/video/access";
import { json, staffSession } from "@/lib/video/http";

export const runtime = "nodejs";

/** Staff list of a class's YouTube lessons with publication and import state. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await staffSession();
  if (user instanceof Response) return user;
  const { id: classId } = await params;
  const cls = await getStaffClass(user, classId);
  if (!cls) return json({ error: "Class not found" }, 404);
  const videos = await listClassVideos(
    classId,
    user.role === "ADMIN" ? null : cls.teacherId,
  );
  return json({ videos });
}
