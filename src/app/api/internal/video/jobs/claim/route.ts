import { claimImport } from "@/lib/video/imports";
import { machineBody, machineError, machineJson } from "@/lib/video/machine";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = await machineBody(req);
  if (body instanceof Response) return body;
  try {
    const modes = Array.isArray(body.modes)
      ? body.modes.filter(
          (m): m is string => m === "PILOT_REPLAY" || m === "LOCAL_MEDIA",
        )
      : ["PILOT_REPLAY"];
    const job = await claimImport({
      worker: String(body.worker ?? "processor"),
      modes,
    });
    return machineJson({ job });
  } catch (err) {
    return machineError(err);
  }
}
