import { prisma } from "@/lib/prisma";
import { getStaffClass } from "@/lib/video/access";
import { parseYouTubeId } from "@/lib/video/core";
import { errorResponse, json, readJson, staffSession } from "@/lib/video/http";
import { createYouTubeMaterial, PILOT_VIDEO_IDS } from "@/lib/video/imports";
import { enqueueVideoImport } from "@/lib/queue";
import { lookupOEmbed, PILOT_DURATIONS_MS } from "@/lib/video/youtube-meta";

export const runtime = "nodejs";

const PERMISSIONS = ["LINK_ONLY", "TRANSCRIPT", "AUDIOVISUAL"] as const;

/**
 * Add a YouTube lesson to a class. The existing PDF upload contract is
 * untouched. Body: { url, title, durationMs, topicId?, processingPermission,
 * analyze, rightsConfirmed, shareConfirmed }.
 *
 * Ownership: a teacher owns what they add; an admin adds on behalf of the
 * class owner (never a null-teacher global pool row).
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await staffSession();
  if (user instanceof Response) return user;
  try {
    const { id: classId } = await params;
    const cls = await getStaffClass(user, classId);
    if (!cls) return json({ error: "Class not found" }, 404);
    const b = await readJson<Record<string, unknown>>(req);
    const youtubeId = parseYouTubeId(String(b.url ?? ""));
    if (!youtubeId)
      return json({ error: "Paste a link to a single YouTube video." }, 400);
    if (b.shareConfirmed !== true)
      return json(
        {
          error:
            "Confirm that the whole upload is appropriate for this class to watch.",
        },
        400,
      );
    const permission = PERMISSIONS.includes(b.processingPermission as never)
      ? (b.processingPermission as (typeof PERMISSIONS)[number])
      : "LINK_ONLY";
    const analyze = b.analyze === true && permission !== "LINK_ONLY";
    if (analyze && b.rightsConfirmed !== true)
      return json(
        {
          error:
            "Confirm you have the right to transcribe and analyze this video.",
        },
        400,
      );
    const title = String(b.title ?? "").trim();
    if (!title)
      return json(
        { error: "Give the lesson a title or learning objective." },
        400,
      );
    const durationMs = PILOT_DURATIONS_MS[youtubeId] ?? Number(b.durationMs);
    if (
      !Number.isInteger(durationMs) ||
      durationMs < 1000 ||
      durationMs > 6 * 3600_000
    )
      return json(
        {
          error:
            "We couldn't confirm the video's length. Let the preview load, then try again.",
        },
        400,
      );
    const existing = await prisma.learningMaterial.findFirst({
      where: {
        sourceType: "YOUTUBE",
        classLinks: { some: { classId } },
        video: { youtubeId },
      },
      select: { id: true },
    });
    if (existing)
      return json(
        {
          error: "This video is already in the class.",
          materialId: existing.id,
        },
        409,
      );
    let topicId: string | null = null;
    if (typeof b.topicId === "string" && b.topicId) {
      const topic = await prisma.topic.findFirst({
        where: {
          id: b.topicId,
          teacherId: cls.teacherId,
          contentType: "MATERIAL",
        },
        select: { id: true },
      });
      if (!topic) return json({ error: "Unknown material topic." }, 400);
      topicId = topic.id;
    }
    const meta = await lookupOEmbed(youtubeId);
    if (meta.status === "REMOVED")
      return json(
        { error: "YouTube reports this video as private or removed." },
        400,
      );
    if (meta.status === "EMBED_BLOCKED")
      return json(
        { error: "The owner has disabled embedding for this video." },
        400,
      );
    const created = await createYouTubeMaterial({
      ownerTeacherId: cls.teacherId,
      classId,
      requestedByUserId: user.id,
      youtubeId,
      title,
      durationMs,
      channelTitle: meta.status === "AVAILABLE" ? meta.channelTitle : null,
      attribution:
        meta.status === "AVAILABLE"
          ? `${meta.channelTitle} · “${meta.title}” on YouTube`
          : null,
      topicId,
      processingPermission: permission,
      analyze,
      importMode: PILOT_VIDEO_IDS.includes(youtubeId)
        ? "PILOT_REPLAY"
        : "LOCAL_MEDIA",
    });
    if (created.importId) {
      try {
        enqueueVideoImport(created.importId);
      } catch (e) {
        console.warn("[video] enqueue failed; reconciler will pick it up", e);
      }
    }
    return json(created, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
