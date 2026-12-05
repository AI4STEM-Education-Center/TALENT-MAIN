"use client";
import { useState } from "react";
import { signOut, useSession } from "next-auth/react";
import { redirect, usePathname } from "next/navigation";
import { Sidebar } from "@/components/dashboard/sidebar";
import { ResearchGates } from "@/components/consent/ResearchGates";
import { SessionRecorder } from "@/components/session-recorder/SessionRecorder";
import { flushSessionRecording } from "@/components/session-recorder/recorder";
import { AssistantWidget } from "@/components/assistant/AssistantWidget";
import { PausedFetchGuard } from "@/components/student/PausedFetchGuard";
import { AssistantProvider } from "@/components/assistant/assistant-context";
import { SessionProvider } from "next-auth/react";
import { Menu, BookOpen, PanelLeft, Eye } from "lucide-react";
import { cn } from "@/lib/utils";
import { isRole, type Role } from "@/lib/roles";
import { RESEARCHER_VIEW_ONLY_NOTICE } from "@/lib/researcher-access";
import { ThemeToggle } from "@/components/theme-toggle";
import { PAUSED_PAGE_PATH } from "@/lib/platform-paused";

function DashboardContent({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const pathname = usePathname();

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full size-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!session) {
    redirect("/login");
  }

  // An unrecognized value (a hand-edited row) falls back to the student rail,
  // which links only to pages the proxy already guards.
  const role: Role = isRole(session.user.role) ? session.user.role : "STUDENT";

  // A paused student gets a bare page: no sidebar, assistant or research
  // prompts, so nothing on screen calls an API the proxy is refusing.
  if (role === "STUDENT" && pathname === PAUSED_PAGE_PATH) {
    return <main className="min-h-screen bg-background">{children}</main>;
  }

  return (
    <AssistantProvider>
      <div className="flex min-h-screen bg-background">
        {role === "STUDENT" && <PausedFetchGuard />}
        <ResearchGates />
        {/* Research session replay: students only, server-gated on consent. */}
        {role === "STUDENT" && <SessionRecorder />}
        <Sidebar
          role={role}
          firstName={session.user.firstName}
          lastName={session.user.lastName}
          onSignOut={async () => {
            // Upload the tail of the recording while the session still exists.
            await flushSessionRecording().catch(() => null);
            await signOut({ redirect: false });
            window.location.href = `${window.location.origin}/login`;
          }}
          mobileOpen={sidebarOpen}
          onMobileClose={() => setSidebarOpen(false)}
          desktopOpen={desktopSidebarOpen}
          onDesktopClose={() => setDesktopSidebarOpen(false)}
        />

        <div
          className={cn(
            "flex-1 flex flex-col min-w-0 [--dashboard-header-h:57px]",
            desktopSidebarOpen && "md:[--dashboard-header-h:0px]",
          )}
        >
          {/* Top bar — always on mobile; on md+ only when the sidebar is collapsed */}
          <header
            className={cn(
              "sticky top-0 z-40 flex items-center gap-3 px-4 py-3 bg-background border-b border-border",
              desktopSidebarOpen && "md:hidden",
            )}
          >
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setSidebarOpen(true)}
              className="md:hidden p-2 rounded-md text-foreground/70 hover:text-foreground hover:bg-accent transition-colors"
            >
              <Menu className="size-5" />
            </button>
            <button
              type="button"
              aria-label="Show sidebar"
              onClick={() => setDesktopSidebarOpen(true)}
              className="hidden md:block p-2 rounded-md text-foreground/70 hover:text-foreground hover:bg-accent transition-colors"
            >
              <PanelLeft className="size-5" />
            </button>
            <div className="flex items-center gap-2">
              <div className="size-7 rounded-lg bg-primary/10 flex items-center justify-center">
                <BookOpen className="size-3.5 text-primary" />
              </div>
              <span className="font-bold text-sm text-foreground">
                AI4Talent
              </span>
            </div>
            <ThemeToggle className="ml-auto p-2 rounded-md text-foreground/70 hover:text-foreground hover:bg-accent" />
          </header>

          {/* `relative` keeps any uncontained position:absolute descendant
              (such as Tailwind's `sr-only`) from escaping into <html>, which
              would otherwise grow the document past the min-h-screen flex shell
              and let the sticky sidebar scroll off the top. */}
          <main className="relative flex-1 overflow-auto">
            {/* Cap content width so inputs/bars/boxes don't stretch the full
                viewport, but stay left-aligned (no mx-auto) so content hugs the
                sidebar instead of floating centered. Views that need the whole
                viewport (simulations) open in a pop-up instead. */}
            <div className="w-full max-w-7xl">
              {/* Research scientists browse the admin data pages read-only;
                  the APIs refuse their writes, and this says so up front. */}
              {role === "RESEARCHER" &&
                pathname?.startsWith("/admin") &&
                !pathname.startsWith("/admin/research-email") && (
                  <div
                    role="note"
                    className="mx-4 mt-4 md:mx-8 flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
                  >
                    <Eye className="size-4 shrink-0" />
                    {RESEARCHER_VIEW_ONLY_NOTICE}
                  </div>
                )}
              {children}
            </div>
          </main>
        </div>

        {/* The assistant panel. Its trigger lives in the sidebar (AssistantLauncher);
            the panel is mounted here so it overlays the viewport rather than the
            16rem rail, and so the transcript survives navigation. It self-hides
            unless this user's audience has an assistant an admin turned on. */}
        <AssistantWidget />
      </div>
    </AssistantProvider>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SessionProvider>
      <DashboardContent>{children}</DashboardContent>
    </SessionProvider>
  );
}
