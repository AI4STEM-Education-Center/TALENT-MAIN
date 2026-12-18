import { staffScope } from "@/lib/video/access";
import { searchVideoClips } from "@/lib/video/search";
import {
  errorResponse,
  json,
  rateLimited,
  readJson,
  staffSession,
} from "@/lib/video/http";

export const runtime = "nodejs";

/**
 * Staff search over a class's videos (working revisions, staff notes
 * included). Body: { query, context?, fast? }.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await staffSession();
  if (user instanceof Response) return user;
  try {
    const { id: classId } = await params;
    const body = await readJson<{
      query?: unknown;
      context?: unknown;
      fast?: unknown;
    }>(req);
    const query = typeof body.query === "string" ? body.query : "";
    const context = typeof body.context === "string" ? body.context : null;
    const scope = await staffScope(user, classId);
    if (!scope) return json({ error: "Class not found" }, 404);
    const fast = body.fast === true;
    if (!fast && rateLimited(`staff-search:${user.id}`, 40))
      return json(
        { error: "Too many searches. Wait a moment and try again." },
        429,
      );
    const result = await searchVideoClips({
      scope,
      query,
      context,
      surface: "teacher",
      skipModels: fast,
    });
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
