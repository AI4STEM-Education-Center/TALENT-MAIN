import { NextResponse } from "next/server";
import { verifySignature } from "./signing";
import { isVideoFeatureEnabled } from "./access";
import { JobError } from "./imports";

/**
 * Shared guard for /api/internal/video/jobs/*: feature switch, HMAC signature
 * with replay protection, and environment scoping (a dev processor can never
 * write into production). Returns the parsed body or an error response.
 */
export async function machineBody(
  req: Request,
): Promise<Record<string, unknown> | Response> {
  const noStore = { "Cache-Control": "no-store" };
  if (!isVideoFeatureEnabled())
    return NextResponse.json(
      { error: "Not found" },
      { status: 404, headers: noStore },
    );
  const raw = await req.text();
  if (raw.length > 1_000_000)
    return NextResponse.json(
      { error: "too large" },
      { status: 413, headers: noStore },
    );
  const path = new URL(req.url).pathname;
  const sig = verifySignature(
    req.headers.get("x-video-signature"),
    "POST",
    path,
    raw,
  );
  if (!sig.ok) {
    console.warn(`[video] rejected processor call to ${path}: ${sig.reason}`);
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: noStore },
    );
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    return NextResponse.json(
      { error: "malformed" },
      { status: 400, headers: noStore },
    );
  }
  const env = process.env.APP_ENV || "dev";
  if (body.env !== env)
    return NextResponse.json(
      { error: "wrong environment" },
      { status: 409, headers: noStore },
    );
  return body;
}

export function machineJson(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function machineError(err: unknown) {
  if (err instanceof JobError)
    return machineJson({ error: err.message }, err.status);
  console.error("[video] processor route failed", err);
  return machineJson({ error: "internal error" }, 500);
}
