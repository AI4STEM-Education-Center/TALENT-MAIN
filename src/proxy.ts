import { guardStudentClassAccess } from "@/lib/class-access-guard";
import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/rate-limit";
import { trackRequest } from "@/lib/usage-tracker";
import { isTeacherConsentBlocked } from "@/lib/consent-claim";
import {
  STUDENT,
  TEACHER,
  canViewAdminData,
  homePathForRole,
  isResearcher,
} from "@/lib/roles";
import { isResearcherAdminPath } from "@/lib/researcher-access";

const ALLOWED_HOSTS = [
  "dev.ai4talent.org",
  "temp.ai4talent.org",
  "localhost",
  "localhost:3000",
];

/**
 * Whether the request is a page load rather than a data call. Only a navigation
 * or an explicit request for HTML can make use of a redirect to the login form;
 * a `fetch` asks for any content type and reports a cors/same-origin mode.
 */
function wantsDocument(req: { headers: { get(name: string): string | null } }) {
  return (
    req.headers.get("sec-fetch-mode") === "navigate" ||
    (req.headers.get("accept") ?? "").includes("text/html")
  );
}
const VIDEO_PROCESSOR_PATHS = new Set([
  "/api/internal/video/jobs/claim",
  "/api/internal/video/jobs/heartbeat",
  "/api/internal/video/jobs/batch",
  "/api/internal/video/jobs/finish",
]);

export default auth(async (req) => {
  // --- Host validation: reject requests from unknown domains ---
  const host = (
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    ""
  ).toLowerCase();

  const isAllowedHost =
    host === "ai4talent.org" ||
    host.endsWith(".ai4talent.org") ||
    ALLOWED_HOSTS.includes(host);

  if (!isAllowedHost) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const { pathname } = req.nextUrl;
  const requestedPath = `${pathname}${req.nextUrl.search ?? ""}`;

  // Feed the admin system log's traffic samples (request + unique-IP counts).
  // Counted after host validation so rejected garbage doesn't inflate usage.
  trackRequest(clientIp(req), pathname);

  // --- CSRF defense-in-depth: reject cross-site state-changing API requests ---
  // The session cookie is SameSite=Lax (NextAuth default), which already blocks
  // most cross-site writes; this adds an explicit Origin check on mutating API
  // calls (incl. the public auth/invitation routes). Same-origin browser
  // requests send an Origin matching the host; a mismatch is cross-site.
  // Requests with no Origin (server-to-server, same-origin navigations) are
  // left to the cookie's SameSite protection.
  const method = req.method;
  const isMutation = !!method && !["GET", "HEAD", "OPTIONS"].includes(method);
  if (isMutation && pathname.startsWith("/api/")) {
    const origin = req.headers.get("origin");
    if (origin) {
      let originHost = "";
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        originHost = "\0invalid";
      }
      if (originHost !== host) {
        return new NextResponse("Forbidden", { status: 403 });
      }
    }
  }

  const session = req.auth;

  // Public routes
  const publicRoutes = [
    "/",
    "/login",
    "/register",
    // Legacy link: redirects to /register (kept so old links keep working).
    "/admin-register",
    // Password recovery: reachable precisely when the user has no session.
    "/forgot-password",
    "/reset-password",
  ];
  const isPublicRoute = publicRoutes.includes(pathname);
  const isInviteRoute = pathname.startsWith("/invite/");
  const isApiAuth = pathname.startsWith("/api/auth");
  // Machine-to-machine pressure-result ingestion authenticates with its own
  // bearer token inside the route. GET history remains under /api/admin/*.
  const isPressureResultIngest = pathname === "/api/pressure-results";
  // The local video processor leases import jobs over these EXACT machine
  // paths. Each handler verifies an HMAC signature, lease token and
  // environment itself (src/lib/video/signing.ts); browser sessions are
  // neither needed nor accepted there.
  const isVideoProcessorRoute = VIDEO_PROCESSOR_PATHS.has(pathname);
  // Invitation API must be public: unauthenticated students need to validate
  // tokens and POST to enroll (signup flow) before they have a session.
  const isApiInvitation = pathname.startsWith("/api/invitations/");
  // Emailed post-survey links: the per-person token in the path is the
  // credential, so participants can answer without signing in.
  const isSurveyLink =
    pathname.startsWith("/survey/") ||
    pathname.startsWith("/api/surveys/invite/");

  if (
    isPublicRoute ||
    isInviteRoute ||
    isSurveyLink ||
    isApiAuth ||
    isApiInvitation ||
    isPressureResultIngest ||
    isVideoProcessorRoute
  ) {
    return NextResponse.next();
  }

  // Not authenticated — redirect to login
  if (!session) {
    // A data request gets an answer it can read. Redirecting a `fetch` sends it
    // to the login page, which it follows and then parses as JSON: the caller
    // reports "Unexpected token '<'" and the teacher has no way to tell that
    // their session simply expired. Navigations still get the login form.
    if (pathname.startsWith("/api/") && !wantsDocument(req)) {
      return NextResponse.json(
        { error: "Your session has expired. Sign in again to continue." },
        { status: 401 },
      );
    }
    const loginUrl = new URL("/login", req.url);
    // Keep the query string so deep links (e.g. a review page's ?batchId=)
    // survive the sign-in round trip.
    loginUrl.searchParams.set("callbackUrl", requestedPath);
    return NextResponse.redirect(loginUrl);
  }

  const role = session.user?.role;

  // --- Class access pause (admin "disable class"). Next 16 runs this proxy on
  // the Node.js runtime and this file already imports Prisma through
  // @/lib/auth, so a short-cached DB lookup is fine here. It reads live
  // enrollment state on every request, so already-signed-in students are cut
  // off on their next request and re-enabling takes effect within the cache
  // TTL; a JWT claim could do neither. Blocks every /api/* call and student
  // page for a paused student; see src/lib/class-access-guard.ts.
  const pauseResponse = await guardStudentClassAccess(req, session);
  if (pauseResponse) return pauseResponse;

  // Role-based path guards. Every dashboard area is listed: the admin pages are
  // client components that fetch from /api/admin/* (which enforce their own
  // role checks), so a missing guard here did not leak data — but it did let
  // any signed-in student or teacher load the admin UI and enumerate the admin
  // surface. Matched exactly rather than by prefix so a public sibling such as
  // "/admin-register" (now a redirect to /register) is never swept up by it.
  // Anyone on the wrong area goes to their own home (homePathForRole).
  const isAdminArea = pathname === "/admin" || pathname.startsWith("/admin/");
  if (isAdminArea && !canViewAdminData(role)) {
    return NextResponse.redirect(new URL(homePathForRole(role), req.url));
  }
  // Research scientists live in the admin dashboard, but only on the read-only
  // data pages allowlisted in src/lib/researcher-access.ts; the config pages
  // (AI config, e-mail, backups, invite codes, ...) send them back to /admin.
  if (isAdminArea && isResearcher(role) && !isResearcherAdminPath(pathname)) {
    return NextResponse.redirect(new URL(homePathForRole(role), req.url));
  }
  if (pathname.startsWith("/teacher") && role !== TEACHER) {
    return NextResponse.redirect(new URL(homePathForRole(role), req.url));
  }
  if (pathname.startsWith("/student") && role !== STUDENT) {
    return NextResponse.redirect(new URL(homePathForRole(role), req.url));
  }

  // --- IRB consent hard-gate: a teacher must agree to the research consent
  // form before using any instructor tool (see docs/plans/consent-compliance-plan.md
  // §2). session.user.consentDecision is a JWT claim stamped at sign-in / on
  // an explicit session refresh (src/lib/auth.ts) — it can lag a few minutes
  // behind a brand-new form version being published, which is an accepted
  // tradeoff so this check stays a cheap JWT read rather than a per-request
  // database query. The client-side ConsentGate (mounted in the dashboard
  // layout) does a fresh, un-cached check on every page load and is what
  // actually renders the form, so that staleness window is short in practice.
  // Students are never redirected here — declining is a complete, valid
  // answer for them, enforced only by the modal appearing until they decide.
  //
  // A deployment with no published TEACHER form gates nobody: the claim is
  // stamped NOT_REQUIRED in that case precisely so this never redirects to a
  // page that has no form to show (which looped — see consent-claim.ts).
  const isConsentRoute =
    pathname === "/teacher/consent-required" || pathname === "/api/consent";
  if (
    role === "TEACHER" &&
    !isConsentRoute &&
    isTeacherConsentBlocked(session.user?.consentDecision)
  ) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          error:
            "You must respond to the research consent form before using this feature.",
        },
        { status: 403 },
      );
    }
    if (pathname.startsWith("/teacher")) {
      // Bring the teacher back to the page they asked for once they agree.
      const consentUrl = new URL("/teacher/consent-required", req.url);
      consentUrl.searchParams.set("callbackUrl", requestedPath);
      return NextResponse.redirect(consentUrl);
    }
  }

  return NextResponse.next();
});

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|stt-pcm-capture-worklet\\.js|public).*)",
  ],
};
