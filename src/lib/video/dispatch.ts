import { prisma } from "@/lib/prisma";
import { parseJsonArray } from "./core";
import { lookupOEmbed } from "./youtube-meta";

/**
 * EC2-side "Validate" stage for a queued import, run by the worker. Cheap and
 * bounded: one oEmbed lookup. It never downloads media or waits for the
 * remote import; the row stays QUEUED for the local processor's lease.
 * A confirmed removal or blocked embed fails the import for staff review.
 */
export async function dispatchVideoImport(importId: string): Promise<string> {
  const job = await prisma.videoImport.findUnique({
    where: { id: importId },
    include: {
      revision: { select: { youtubeId: true, sourceId: true, status: true } },
    },
  });
  if (!job || job.status !== "QUEUED" || job.revision.status !== "PROCESSING")
    return "skipped";
  const meta = await lookupOEmbed(job.revision.youtubeId);
  const now = new Date();
  if (meta.status === "REMOVED" || meta.status === "EMBED_BLOCKED") {
    await prisma.$transaction([
      prisma.videoSource.update({
        where: { id: job.revision.sourceId },
        data: { availability: meta.status, availabilityCheckedAt: now },
      }),
      prisma.videoImport.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorMessage:
            meta.status === "REMOVED"
              ? "YouTube reports the video as private or removed."
              : "Embedding is disabled for this video.",
          finishedAt: now,
        },
      }),
      prisma.videoRevision.update({
        where: { id: job.revisionId },
        data: { status: "FAILED" },
      }),
    ]);
    return meta.status;
  }
  if (meta.status === "UNKNOWN") {
    const warnings = parseJsonArray(job.warnings);
    warnings.push(`Availability check skipped (${meta.reason}).`);
    await prisma.videoImport.update({
      where: { id: job.id },
      data: { warnings: JSON.stringify(warnings.slice(-20)) },
    });
    return "unknown";
  }
  await prisma.videoSource.update({
    where: { id: job.revision.sourceId },
    data: { availability: "AVAILABLE", availabilityCheckedAt: now },
  });
  return "available";
}
