import { prisma } from "@/lib/prisma";
import {
  getStaffClass,
  getStaffVideoMaterial,
  type SessionUser,
} from "./access";
import { listClassVideos } from "./list";
import { loadStudio } from "./studio";

/** Server-side data for a studio page, or null when the user may not see it. */
export async function loadStudioPage(
  user: SessionUser,
  classId: string,
  materialId: string,
) {
  const ctx = await getStaffVideoMaterial(user, materialId, classId);
  if (!ctx) return null;
  const [studio, videos, topics] = await Promise.all([
    loadStudio(materialId, classId),
    listClassVideos(classId, user.role === "ADMIN" ? null : ctx.cls.teacherId),
    prisma.topic.findMany({
      where: { teacherId: ctx.cls.teacherId, contentType: "MATERIAL" },
      select: { id: true, name: true },
      orderBy: [{ order: "asc" }, { name: "asc" }],
    }),
  ]);
  if (!studio) return null;
  return { cls: ctx.cls, studio, videos, topics };
}

export async function firstClassVideo(user: SessionUser, classId: string) {
  const cls = await getStaffClass(user, classId);
  if (!cls) return null;
  const [videos, topics] = await Promise.all([
    listClassVideos(classId, user.role === "ADMIN" ? null : cls.teacherId),
    prisma.topic.findMany({
      where: { teacherId: cls.teacherId, contentType: "MATERIAL" },
      select: { id: true, name: true },
    }),
  ]);
  return { cls, first: videos[0] ?? null, topics };
}
