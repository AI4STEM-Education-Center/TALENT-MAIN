import { describe, expect, it } from "vitest";
import { signRequest, verifySignature } from "./signing";

const SECRET = "s".repeat(48);
const PATH = "/api/internal/video/jobs/claim";

describe("processor request signing", () => {
  it("accepts a fresh, correctly signed request once", () => {
    const now = 1_800_000_000;
    const body = '{"env":"dev"}';
    const h = signRequest(SECRET, "POST", PATH, body, now, "nonce-aaaaaaaa1");
    expect(verifySignature(h, "POST", PATH, body, SECRET, now)).toEqual({
      ok: true,
    });
    expect(verifySignature(h, "POST", PATH, body, SECRET, now)).toEqual({
      ok: false,
      reason: "replayed nonce",
    });
  });

  it("rejects tampering, wrong paths, stale requests and bad secrets", () => {
    const now = 1_800_000_100;
    const h = signRequest(SECRET, "POST", PATH, "{}", now, "nonce-bbbbbbbb2");
    expect(verifySignature(h, "POST", PATH, '{"x":1}', SECRET, now).ok).toBe(
      false,
    );
    expect(
      verifySignature(
        h,
        "POST",
        "/api/internal/video/jobs/finish",
        "{}",
        SECRET,
        now,
      ).ok,
    ).toBe(false);
    expect(verifySignature(h, "POST", PATH, "{}", SECRET, now + 301)).toEqual({
      ok: false,
      reason: "stale request",
    });
    expect(verifySignature(h, "POST", PATH, "{}", "t".repeat(48), now).ok).toBe(
      false,
    );
    expect(verifySignature(h, "POST", PATH, "{}", "short", now)).toEqual({
      ok: false,
      reason: "processor secret not configured",
    });
    expect(verifySignature(null, "POST", PATH, "{}", SECRET, now).ok).toBe(
      false,
    );
    expect(
      verifySignature("t=1,n=x,s=zz", "POST", PATH, "{}", SECRET, now).ok,
    ).toBe(false);
  });
});
