import { finishImport } from "@/lib/video/imports";
import { machineBody, machineError, machineJson } from "@/lib/video/machine";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = await machineBody(req);
  if (body instanceof Response) return body;
  try {
    const status =
      body.status === "SUCCEEDED" ||
      body.status === "FAILED" ||
      body.status === "CANCELLED"
        ? body.status
        : null;
    if (!status) return machineJson({ error: "bad status" }, 400);
    return machineJson(
      await finishImport({
        importId: String(body.importId ?? ""),
        leaseToken: String(body.leaseToken ?? ""),
        status,
        coverage: typeof body.coverage === "string" ? body.coverage : undefined,
        error: typeof body.error === "string" ? body.error : undefined,
        fingerprint:
          typeof body.fingerprint === "string" ? body.fingerprint : undefined,
        retryable: body.retryable !== false,
        provenance:
          body.provenance && typeof body.provenance === "object"
            ? (body.provenance as Record<string, unknown>)
            : undefined,
      }),
    );
  } catch (err) {
    return machineError(err);
  }
}
