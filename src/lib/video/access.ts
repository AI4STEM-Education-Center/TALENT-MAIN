import { prisma } from "@/lib/prisma";

/**
 * Who may see which YouTube revisions. Every search, playback resolution and
 * studio read goes through here so class scope is decided in one place.
 *
 *   staff (teacher)  videos linked to a class the teacher owns AND authored by
 *                    them; works on the latest reviewable revision.
 *   staff (admin)    any video, any granting class (read + write through the
 *                    admin routes); same working revision.
 *   student          videos linked to a class the student is enrolled in, with
 *                    a published revision and a source not confirmed removed.
 *                    Only the published revision is ever searchable.
 */

export type SessionUser = { id: string; role?: string | null };

export function isVideoFeatureEnabled(): boolean {
  return process.env.VIDEO_FEATURE_ENABLED === "true";
}

/** Revision statuses a staff member can search, inspect and edit. */
export const STAFF_REVISION_STATUSES = ["REVIEW", "PUBLISHED"] as const;

export type ScopedRevision = {
  revisionId: string;
  materialId: string;
  sourceId: string;
  youtubeId: string;
  title: string;
  durationMs: number;
  indexVersion: number;
  dataOrigin: string;
  published: boolean;
};

export type VideoScope = {
  audience: "STAFF" | "STUDENT";
  /** The class whose annotations, pins and dismissals apply. */
  classId: string;
  revisions: ScopedRevision[];
};

async function teacherIdFor(userId: string): Promise<string | null> {
  const t = await prisma.teacher.findUnique({
    where: { userId },
    select: { id: true },
  });
  return t?.id ?? null;
}

/**
 * Staff may manage a class's videos when they own the class (teacher) or are
 * an administrator. Returns the class or null; callers answer 404 on null.
 */
export async function getStaffClass(user: SessionUser, classId: string) {
  if (user.role === "ADMIN") {
    return prisma.class.findUnique({
      where: { id: classId },
      select: { id: true, name: true, teacherId: true },
    });
  }
  if (user.role !== "TEACHER") return null;
  const teacherId = await teacherIdFor(user.id);
  if (!teacherId) return null;
  return prisma.class.findFirst({
    where: { id: classId, teacherId },
    select: { id: true, name: true, teacherId: true },
  });
}

/**
 * The YouTube material if this staff user may edit it in the context of
 * `classId`: the material is linked to that class, and the user is the
 * owning teacher or an administrator.
 */
export async function getStaffVideoMaterial(
  user: SessionUser,
  materialId: string,
  classId: string,
) {
  const cls = await getStaffClass(user, classId);
  if (!cls) return null;
  const material = await prisma.learningMaterial.findFirst({
    where: {
      id: materialId,
      sourceType: "YOUTUBE",
      classLinks: { some: { classId } },
      ...(user.role === "ADMIN" ? {} : { teacherId: cls.teacherId }),
    },
    include: {
      video: true,
      classLinks: { select: { class: { select: { id: true, name: true } } } },
      topic: { select: { id: true, name: true, contentType: true } },
    },
  });
  if (!material?.video) return null;
  return { cls, material, source: material.video };
}

/** Latest revision staff can work with (review or published), else null. */
export async function getWorkingRevision(sourceId: string) {
  return prisma.videoRevision.findFirst({
    where: { sourceId, status: { in: [...STAFF_REVISION_STATUSES] } },
    orderBy: { number: "desc" },
  });
}

/** Staff search scope for a class: each linked video's working revision. */
export async function staffScope(
  user: SessionUser,
  classId: string,
): Promise<VideoScope | null> {
  const cls = await getStaffClass(user, classId);
  if (!cls) return null;
  const sources = await prisma.videoSource.findMany({
    where: {
      material: {
        sourceType: "YOUTUBE",
        classLinks: { some: { classId } },
        ...(user.role === "ADMIN" ? {} : { teacherId: cls.teacherId }),
      },
    },
    select: {
      id: true,
      materialId: true,
      youtubeId: true,
      durationMs: true,
      dataOrigin: true,
      publishedRevisionId: true,
      material: { select: { title: true, originalName: true } },
      revisions: {
        where: { status: { in: [...STAFF_REVISION_STATUSES] } },
        orderBy: { number: "desc" },
        take: 1,
        select: {
          id: true,
          indexVersion: true,
          durationMs: true,
          youtubeId: true,
        },
      },
    },
  });
  return {
    audience: "STAFF",
    classId,
    revisions: sources.flatMap((s) =>
      s.revisions.map((r) => ({
        revisionId: r.id,
        materialId: s.materialId,
        sourceId: s.id,
        youtubeId: r.youtubeId,
        title: s.material.title ?? s.material.originalName,
        durationMs: r.durationMs,
        indexVersion: r.indexVersion,
        dataOrigin: s.dataOrigin,
        published: s.publishedRevisionId === r.id,
      })),
    ),
  };
}

/**
 * Student search scope inside one enrolled class: only published revisions
 * of videos granted to that class. Null when the student is not enrolled, so
 * callers can 404 without revealing whether the class exists.
 */
export async function studentScope(
  studentId: string,
  classId: string,
): Promise<VideoScope | null> {
  const enrollment = await prisma.classEnrollment.findUnique({
    where: {
      classId_studentId: { classId, studentId },
      class: { disabledAt: null },
    },
    select: { id: true },
  });
  if (!enrollment) return null;
  const sources = await prisma.videoSource.findMany({
    where: {
      publishedRevisionId: { not: null },
      availability: { not: "REMOVED" },
      material: {
        sourceType: "YOUTUBE",
        uploadStatus: "READY",
        classLinks: { some: { classId } },
      },
    },
    select: {
      id: true,
      materialId: true,
      dataOrigin: true,
      material: { select: { title: true, originalName: true } },
      publishedRevision: {
        select: {
          id: true,
          indexVersion: true,
          durationMs: true,
          youtubeId: true,
        },
      },
    },
  });
  return {
    audience: "STUDENT",
    classId,
    revisions: sources.flatMap((s) =>
      s.publishedRevision
        ? [
            {
              revisionId: s.publishedRevision.id,
              materialId: s.materialId,
              sourceId: s.id,
              youtubeId: s.publishedRevision.youtubeId,
              title: s.material.title ?? s.material.originalName,
              durationMs: s.publishedRevision.durationMs,
              indexVersion: s.publishedRevision.indexVersion,
              dataOrigin: s.dataOrigin,
              published: true,
            },
          ]
        : [],
    ),
  };
}

/**
 * A published video material the student may open, with the enrolled classes
 * that grant it. Null (-> 404) for drafts, revoked links, removed sources and
 * other classes' videos alike.
 */
export async function getStudentVideoMaterial(
  studentId: string,
  materialId: string,
) {
  const material = await prisma.learningMaterial.findFirst({
    where: {
      id: materialId,
      sourceType: "YOUTUBE",
      uploadStatus: "READY",
      video: {
        publishedRevisionId: { not: null },
        availability: { not: "REMOVED" },
      },
      classLinks: {
        some: {
          class: { disabledAt: null, enrollments: { some: { studentId } } },
        },
      },
    },
    include: {
      video: { include: { publishedRevision: true } },
      classLinks: {
        where: {
          class: { disabledAt: null, enrollments: { some: { studentId } } },
        },
        select: { class: { select: { id: true, name: true } } },
      },
      topic: { select: { id: true, name: true, contentType: true } },
    },
  });
  if (!material?.video?.publishedRevision) return null;
  return {
    material,
    source: material.video,
    revision: material.video.publishedRevision,
    classes: material.classLinks.map((l) => l.class),
  };
}
