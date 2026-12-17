import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResearchEmailComposer } from "@/components/admin/research/ResearchEmailComposer";

export default function CompensationEmailPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Thanks students who completed a post-survey and asks them to reply to
          arrange their compensation. Choose which study periods count — one or
          more. Replies go to the reply-to address, and students already reached
          by an earlier compensation email can be skipped. Use the verification
          CSV to export one row per completed student post-survey submission
          (with account email, UGA ID, classes, and compensation email status).
        </p>
        <Button variant="outline" size="sm" asChild>
          <a href="/api/admin/surveys/compensation-export" download>
            <Download className="size-4" /> Export compensation list (CSV)
          </a>
        </Button>
      </div>
      <ResearchEmailComposer kind="COMPENSATION" />
    </div>
  );
}
