import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { staffSession, errorResponse, json } from "@/lib/video/http";
import {
  installPhysicsDemo,
  isDevVideoDemoEnabled,
} from "../../../../../../prisma/dev-video-demo";

// An isolated, dev-only copy. Neither the owner nor a target class can be selected by the caller.
export async function POST(req: Request) {
  if (!isDevVideoDemoEnabled()) return json({ error: "Not found" }, 404);
  const user = await staffSession();
  if (user instanceof Response) return user;
  if (user.role !== "TEACHER") return json({ error: "Teacher required" }, 403);
  if (req.headers.get("x-talent-demo") !== "physics")
    return json({ error: "Missing demo request" }, 400);
  try {
    const teacher = await prisma.teacher.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (!teacher) return json({ error: "Teacher not found" }, 404);
    const classId =
      "video-physics-" +
      createHash("sha256").update(teacher.id).digest("hex").slice(0, 20);
    await installPhysicsDemo(prisma, classId, teacher, user);
    return json({ classId });
  } catch (error) {
    return errorResponse(error);
  }
}
