import { prisma } from "@/lib/prisma";
import { getStaffClass } from "@/lib/video/access";
import { parseYouTubeId } from "@/lib/video/core";
import { json, staffSession } from "@/lib/video/http";
import { PILOT_VIDEO_IDS } from "@/lib/video/imports";
import { lookupOEmbed, PILOT_DURATIONS_MS } from "@/lib/video/youtube-meta";

export const runtime = "nodejs";

/** Validate a pasted link and return what the teacher must confirm. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await staffSession();
  if (user instanceof Response) return user;
  const { id: classId } = await params;
  const cls = await getStaffClass(user, classId);
  if (!cls) return json({ error: "Class not found" }, 404);
  const url = new URL(req.url).searchParams.get("url") ?? "";
  const youtubeId = parseYouTubeId(url);
  if (!youtubeId)
    return json(
      {
        error:
          "That doesn't look like a single YouTube video link. Playlists, live streams and other sites aren't supported yet.",
      },
      400,
    );
  const [meta, existing] = await Promise.all([
    lookupOEmbed(youtubeId),
    prisma.learningMaterial.findFirst({
      where: {
        sourceType: "YOUTUBE",
        classLinks: { some: { classId } },
        video: { youtubeId },
      },
      select: { id: true, title: true },
    }),
  ]);
  return json({
    youtubeId,
    availability: meta.status,
    title: meta.status === "AVAILABLE" ? meta.title : null,
    channelTitle: meta.status === "AVAILABLE" ? meta.channelTitle : null,
    lookupNote: meta.status === "UNKNOWN" ? meta.reason : null,
    knownDurationMs: PILOT_DURATIONS_MS[youtubeId] ?? null,
    pilotEvidenceAvailable: PILOT_VIDEO_IDS.includes(youtubeId),
    existing,
  });
}
