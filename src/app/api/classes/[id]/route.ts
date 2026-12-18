import { USER_PROFILE_SELECT } from "@/lib/user-profile";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  deleteS3Objects,
  listS3Objects,
  getS3Config,
  materialPrefixFromStorageKey,
} from "@/lib/storage";
import { getTeacherClass } from "@/lib/class-access";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;

  // Owner-only: this payload exposes the full roster (student names/emails) and
  // active invitation tokens, so gate it exactly like the PATCH/DELETE verbs.
  // A non-owning teacher (or any student) gets a 404, not a 403, to avoid
  // disclosing that the class exists.
  const owned = await getTeacherClass(session.user.id, id);
  if (!owned)
    return NextResponse.json({ error: "Class not found" }, { status: 404 });

  const cls = await prisma.class.findUnique({
    where: { id },
    include: {
      teacher: { include: { user: { select: USER_PROFILE_SELECT } } },
      enrollments: {
        include: {
          student: { include: { user: { select: USER_PROFILE_SELECT } } },
        },
        orderBy: { joinedAt: "desc" },
      },
      classQuizzes: {
        include: {
          quiz: {
            include: { topic: true, _count: { select: { questions: true } } },
          },
        },
        orderBy: { quiz: { order: "asc" } },
      },
      invitations: { where: { active: true }, orderBy: { createdAt: "desc" } },
      _count: { select: { enrollments: true } },
    },
  });

  if (!cls)
    return NextResponse.json({ error: "Class not found" }, { status: 404 });
  return NextResponse.json(cls);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user || session.user.role !== "TEACHER") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;

  const cls = await getTeacherClass(session.user.id, id);
  if (!cls)
    return NextResponse.json({ error: "Class not found" }, { status: 404 });

  const { name, description } = await req.json();
  const updated = await prisma.class.update({
    where: { id },
    data: {
      name: name?.trim() || cls.name,
      description: description?.trim() ?? cls.description,
    },
  });
  return NextResponse.json(updated);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user || session.user.role !== "TEACHER") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;

  const cls = await getTeacherClass(session.user.id, id);
  if (!cls)
    return NextResponse.json({ error: "Class not found" }, { status: 404 });

  // Capture materials linked to this class before deletion so we can
  // reference-count and clean up S3 for any that become unreferenced.
  const linkedMaterials = await prisma.materialClass.findMany({
    where: { classId: id },
    select: {
      materialId: true,
      material: {
        select: { storageKey: true, bucket: true, sourceType: true },
      },
    },
  });

  // Deleting the class cascades its MaterialClass links; origin materials survive
  // because LearningMaterial.classId is SetNull (not cascade).
  await prisma.class.delete({ where: { id } });

  let bucket: string | undefined;
  try {
    bucket = getS3Config().bucket;
  } catch {
    bucket = undefined;
  }

  for (const link of linkedMaterials) {
    const remaining = await prisma.materialClass.count({
      where: { materialId: link.materialId },
    });
    if (remaining > 0) continue;

    if (bucket && link.material && link.material.sourceType === "FILE") {
      try {
        const prefix = materialPrefixFromStorageKey(link.material.storageKey);
        const keys = await listS3Objects(bucket, prefix);
        if (keys.length > 0) {
          await deleteS3Objects(bucket, keys);
        }
      } catch (e) {
        console.error(
          "Failed to delete S3 objects for material:",
          link.materialId,
          e,
        );
      }
    }

    await prisma.materialPage.deleteMany({
      where: { materialId: link.materialId },
    });
    await prisma.learningMaterial
      .delete({ where: { id: link.materialId } })
      .catch(() => {});
  }

  return NextResponse.json({ success: true });
}
