import { heartbeat } from "@/lib/video/imports";
import { machineBody, machineError, machineJson } from "@/lib/video/machine";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = await machineBody(req);
  if (body instanceof Response) return body;
  try {
    return machineJson(
      await heartbeat({
        importId: String(body.importId ?? ""),
        leaseToken: String(body.leaseToken ?? ""),
        stage: typeof body.stage === "string" ? body.stage : undefined,
        processedMs:
          typeof body.processedMs === "number" ? body.processedMs : undefined,
        warning: typeof body.warning === "string" ? body.warning : undefined,
      }),
    );
  } catch (err) {
    return machineError(err);
  }
}
