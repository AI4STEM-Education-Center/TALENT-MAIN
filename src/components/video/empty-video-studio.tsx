"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Clapperboard, Plus } from "lucide-react";
import { AddYouTubeDialog } from "./add-youtube-dialog";

/** First-run state: no lessons yet. One clear action. */
export function EmptyVideoStudio({
  classId,
  className,
  topics,
  basePath,
  backHref,
}: {
  classId: string;
  className: string;
  topics: { id: string; name: string }[];
  basePath: string;
  backHref: string;
}) {
  const router = useRouter();
  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <Link
        href={backHref}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> {className}
      </Link>
      <div className="rounded-[var(--radius)] border border-dashed p-10 text-center">
        <Clapperboard
          className="mx-auto size-8 text-muted-foreground"
          aria-hidden
        />
        <h1 className="mt-3 text-xl">
          Bring a YouTube lesson into {className}
        </h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
          Paste a link, mark the moments that matter, and publish clips your
          students can replay. With processing rights, TALENT also makes every
          spoken word and on-screen formula searchable.
        </p>
        <div className="mt-5 flex justify-center">
          <AddYouTubeDialog
            classId={classId}
            topics={topics}
            onCreated={(id) => router.push(`${basePath}/${id}`)}
            trigger={
              <span className="inline-flex h-10 items-center gap-2 rounded-[var(--radius)] bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">
                <Plus className="size-4" /> Add YouTube lesson
              </span>
            }
          />
        </div>
      </div>
    </div>
  );
}
