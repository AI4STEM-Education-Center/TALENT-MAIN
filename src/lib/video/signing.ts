import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * Request signing for the machine routes the local processor calls
 * (/api/internal/video/jobs/*). Browser credentials are never enough.
 *
 *   X-Video-Signature: t=<unix seconds>,n=<nonce>,s=<hex>
 *   s = HMAC-SHA256(secret, `${t}.${n}.${METHOD}.${path}.${sha256(body)}`)
 *
 * Requests older than five minutes, or replaying a nonce seen in that window,
 * are rejected. The secret is per environment (VIDEO_PROCESSOR_SECRET).
 */

const WINDOW_S = 300;
const seen = new Map<string, number>();

export function sha256Hex(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function signRequest(
  secret: string,
  method: string,
  path: string,
  body: string,
  now = Math.floor(Date.now() / 1000),
  nonce = randomBytes(12).toString("hex"),
): string {
  const s = createHmac("sha256", secret)
    .update(
      `${now}.${nonce}.${method.toUpperCase()}.${path}.${sha256Hex(body)}`,
    )
    .digest("hex");
  return `t=${now},n=${nonce},s=${s}`;
}

export function verifySignature(
  header: string | null,
  method: string,
  path: string,
  body: string,
  secret: string | undefined = process.env.VIDEO_PROCESSOR_SECRET,
  now = Math.floor(Date.now() / 1000),
): { ok: true } | { ok: false; reason: string } {
  if (!secret || secret.length < 32)
    return { ok: false, reason: "processor secret not configured" };
  if (!header) return { ok: false, reason: "missing signature" };
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const n = parts.n ?? "";
  const s = parts.s ?? "";
  if (
    !Number.isInteger(t) ||
    !/^[A-Za-z0-9_-]{8,64}$/.test(n) ||
    !/^[0-9a-f]{64}$/.test(s)
  )
    return { ok: false, reason: "malformed signature" };
  if (Math.abs(now - t) > WINDOW_S)
    return { ok: false, reason: "stale request" };
  const expected = createHmac("sha256", secret)
    .update(`${t}.${n}.${method.toUpperCase()}.${path}.${sha256Hex(body)}`)
    .digest();
  const given = Buffer.from(s, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: "bad signature" };
  for (const [k, at] of seen) if (now - at > WINDOW_S) seen.delete(k);
  if (seen.has(n)) return { ok: false, reason: "replayed nonce" };
  seen.set(n, now);
  return { ok: true };
}
