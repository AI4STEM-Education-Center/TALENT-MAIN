import { submitBatch } from "@/lib/video/imports";
import { machineBody, machineError, machineJson } from "@/lib/video/machine";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = await machineBody(req);
  if (body instanceof Response) return body;
  try {
    const kind =
      body.kind === "segments"
        ? "segments"
        : body.kind === "cues"
          ? "cues"
          : null;
    if (!kind)
      return machineJson({ error: "kind must be cues or segments" }, 400);
    return machineJson(
      await submitBatch({
        importId: String(body.importId ?? ""),
        leaseToken: String(body.leaseToken ?? ""),
        batchNo: Number(body.batchNo),
        kind,
        items: Array.isArray(body.items) ? body.items : [],
        checksum: String(body.checksum ?? ""),
      }),
    );
  } catch (err) {
    return machineError(err);
  }
}
