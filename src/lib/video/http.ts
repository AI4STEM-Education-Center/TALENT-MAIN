import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  isVideoFeatureEnabled,
  getStaffVideoMaterial,
  type SessionUser,
} from "./access";
import { StudioError } from "./studio";
import { JobError } from "./imports";

/** JSON with protected-response caching disabled. */
export function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export function errorResponse(err: unknown) {
  if (err instanceof StudioError || err instanceof JobError)
    return json({ error: err.message }, err.status);
  console.error("[video]", err);
  return json({ error: "Something went wrong." }, 500);
}

/** Session user if the feature is on and the role is staff (teacher/admin). */
export async function staffSession(): Promise<SessionUser | Response> {
  if (!isVideoFeatureEnabled()) return json({ error: "Not found" }, 404);
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user || (role !== "TEACHER" && role !== "ADMIN"))
    return json({ error: "Unauthorized" }, 401);
  return { id: session.user.id, role };
}

export async function staffMaterial(classId: string, materialId: string) {
  const user = await staffSession();
  if (user instanceof Response) return user;
  const ctx = await getStaffVideoMaterial(user, materialId, classId);
  if (!ctx) return json({ error: "Video not found" }, 404);
  return { user, ...ctx };
}

export async function readJson<T = Record<string, unknown>>(
  req: Request,
): Promise<T> {
  const text = await req.text();
  if (text.length > 200_000) throw new StudioError("Request too large.", 413);
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new StudioError("Malformed JSON.");
  }
}

/**
 * A small per-process fixed-window limiter for search endpoints. The model
 * host is shared, so a single user cannot queue unbounded reranks.
 */
const buckets = new Map<string, { at: number; n: number }>();
export function rateLimited(
  key: string,
  limit: number,
  windowMs = 60_000,
): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now - b.at > windowMs) {
    buckets.set(key, { at: now, n: 1 });
    if (buckets.size > 5000) buckets.clear();
    return false;
  }
  b.n++;
  return b.n > limit;
}
