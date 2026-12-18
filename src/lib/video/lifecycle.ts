import { prisma } from "@/lib/prisma";
import { removeRevisionFromFts } from "./fts";
import { removeRevisionVectors } from "./vector-client";

/**
 * Delete a YouTube material and everything derived from it. Visibility is
 * revoked first (publication pointer cleared), then the rows cascade, then
 * derived search state is purged. There is never any S3 object to remove:
 * the video itself stays on YouTube.
 */
export async function deleteVideoMaterial(materialId: string): Promise<void> {
  const source = await prisma.videoSource.findUnique({
    where: { materialId },
    select: {
      id: true,
      revisions: {
        select: { id: true, importJob: { select: { id: true, status: true } } },
      },
    },
  });
  if (source) {
    await prisma.videoSource.update({
      where: { id: source.id },
      data: { publishedRevisionId: null, publishedAt: null },
    });
    // Stop any in-flight import from writing back.
    await prisma.videoImport.updateMany({
      where: {
        revision: { sourceId: source.id },
        status: { in: ["QUEUED", "LEASED"] },
      },
      data: { cancelRequested: true, status: "CANCELLED" },
    });
  }
  await prisma.learningMaterial.delete({ where: { id: materialId } });
  for (const r of source?.revisions ?? []) {
    try {
      removeRevisionFromFts(r.id);
    } catch (e) {
      console.warn("[video] FTS cleanup failed", e);
    }
    await removeRevisionVectors(r.id).catch(() => undefined);
  }
}
