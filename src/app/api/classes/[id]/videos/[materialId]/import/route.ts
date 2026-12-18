import { prisma } from "@/lib/prisma";
import {
  PIPELINE_VERSION,
  requestCancel,
  retryImport,
  PILOT_VIDEO_IDS,
} from "@/lib/video/imports";
import { enqueueVideoImport } from "@/lib/queue";
import { errorResponse, json, readJson, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

/**
 * Background analysis control. Body: { action: "analyze" | "cancel" | "retry" }.
 * "analyze" creates a new PROCESSING revision with a queued import; the last
 * published revision stays live until the new one is reviewed and published.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; materialId: string }> },
) {
  const { id: classId, materialId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    const b = await readJson<Record<string, unknown>>(req);
    const latest = await prisma.videoRevision.findFirst({
      where: { sourceId: ctx.source.id },
      orderBy: { number: "desc" },
      include: { importJob: true },
    });
    if (b.action === "cancel") {
      if (!latest?.importJob)
        return json({ error: "Nothing is running." }, 409);
      await requestCancel(latest.importJob.id);
      return json({ ok: true });
    }
    if (b.action === "retry") {
      if (!latest?.importJob) return json({ error: "Nothing to retry." }, 409);
      await retryImport(latest.importJob.id);
      try {
        enqueueVideoImport(latest.importJob.id);
      } catch {
        /* reconciler and processor polling pick it up */
      }
      return json({ ok: true });
    }
    if (b.action === "analyze") {
      if (ctx.source.processingPermission === "LINK_ONLY")
        return json(
          {
            error:
              "This lesson is link-only. Confirm processing rights before analysis.",
          },
          409,
        );
      if (latest && latest.status === "PROCESSING")
        return json({ error: "An analysis is already running." }, 409);
      const mode = PILOT_VIDEO_IDS.includes(ctx.source.youtubeId)
        ? "PILOT_REPLAY"
        : "LOCAL_MEDIA";
      const job = await prisma.$transaction(async (tx) => {
        const rev = await tx.videoRevision.create({
          data: {
            sourceId: ctx.source.id,
            number: (latest?.number ?? 0) + 1,
            youtubeId: ctx.source.youtubeId,
            durationMs: ctx.source.durationMs,
            status: "PROCESSING",
          },
        });
        return tx.videoImport.create({
          data: {
            revisionId: rev.id,
            pipelineVersion: PIPELINE_VERSION,
            mode,
            totalMs: ctx.source.durationMs,
            requestedById: ctx.user.id,
          },
        });
      });
      try {
        enqueueVideoImport(job.id);
      } catch {
        /* the durable row is enough; the reconciler resubmits */
      }
      return json({ ok: true, importId: job.id, mode }, 201);
    }
    return json({ error: "Unknown action." }, 400);
  } catch (err) {
    return errorResponse(err);
  }
}
