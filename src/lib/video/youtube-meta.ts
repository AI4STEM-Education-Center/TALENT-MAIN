import { YOUTUBE_ID } from "./core";

/**
 * Public YouTube oEmbed lookup for a VALIDATED video ID. The server never
 * fetches a teacher-typed URL: the request is always built from the parsed
 * 11-character ID against the fixed oEmbed endpoint, without cookies.
 *
 *   200 → available and embeddable (title, channel)
 *   401/403 → embedding disabled by the owner
 *   400/404 → private, removed or unknown
 */
export type OEmbed =
  | { status: "AVAILABLE"; title: string; channelTitle: string }
  | { status: "EMBED_BLOCKED" | "REMOVED" }
  | { status: "UNKNOWN"; reason: string };

export async function lookupOEmbed(youtubeId: string): Promise<OEmbed> {
  if (!YOUTUBE_ID.test(youtubeId)) return { status: "REMOVED" };
  const watch = `https://www.youtube.com/watch?v=${youtubeId}`;
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
      {
        signal: AbortSignal.timeout(3500),
        cache: "no-store",
        credentials: "omit",
      },
    );
    if (res.status === 401 || res.status === 403)
      return { status: "EMBED_BLOCKED" };
    if (res.status === 400 || res.status === 404) return { status: "REMOVED" };
    if (!res.ok) return { status: "UNKNOWN", reason: `HTTP ${res.status}` };
    const data = (await res.json()) as {
      title?: unknown;
      author_name?: unknown;
    };
    return {
      status: "AVAILABLE",
      title: typeof data.title === "string" ? data.title.slice(0, 200) : "",
      channelTitle:
        typeof data.author_name === "string"
          ? data.author_name.slice(0, 200)
          : "",
    };
  } catch {
    return { status: "UNKNOWN", reason: "lookup unavailable" };
  }
}

/** Durations measured in the December pilot (ms), so the demo needs no API key. */
export const PILOT_DURATIONS_MS: Record<string, number> = {
  hTz_rGP4v9Y: 88_956,
  iaauRiRX4do: 137_021,
  "0efXaBr_JcU": 286_813,
};
