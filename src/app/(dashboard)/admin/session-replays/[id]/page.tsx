import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAdminDataPage } from "@/lib/admin-access";
import { isAdmin } from "@/lib/roles";
import { isReplayArea } from "@/lib/session-recording";
import { SessionReplayPlayer } from "@/components/admin/session-replay-player";
import { DeleteRecordingButton } from "@/components/admin/delete-recording-button";
import { LocalTime } from "@/components/ui/local-time";

export default async function SessionReplayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireAdminDataPage();
  const { id } = await params;
  const sp = await searchParams;
  const requestedArea = sp.area;
  const initialArea = isReplayArea(requestedArea) ? requestedArea : null;
  const rawTimestamp = typeof sp.t === "string" ? Number(sp.t) : NaN;
  const initialTimestampMs =
    Number.isFinite(rawTimestamp) && rawTimestamp > 0 ? rawTimestamp : null;
  const recording = await prisma.sessionRecording.findUnique({
    where: { id },
    select: {
      id: true,
      studentId: true,
      startedAt: true,
      entryPath: true,
      deviceType: true,
      viewportWidth: true,
      viewportHeight: true,
      eventCount: true,
      student: {
        select: {
          user: { select: { firstName: true, lastName: true, email: true } },
        },
      },
      chunks: { orderBy: { seq: "asc" }, select: { seq: true } },
    },
  });
  if (!recording) notFound();

  const { user } = recording.student;
  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <Link
          href="/admin/session-replays"
          className="text-primary hover:underline"
        >
          ← All session replays
        </Link>
        <Link
          href={`/admin/students/${recording.studentId}`}
          className="text-primary hover:underline"
        >
          View student timeline →
        </Link>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">
            {user.firstName} {user.lastName}
          </h1>
          <p className="text-sm text-muted-foreground">
            {user.email} · <LocalTime value={recording.startedAt} /> ·{" "}
            <span className="capitalize">{recording.deviceType}</span> ·{" "}
            {recording.viewportWidth}×{recording.viewportHeight} · began on{" "}
            <span className="font-mono">{recording.entryPath}</span>
          </p>
        </div>
        {isAdmin(session.user.role) && (
          <DeleteRecordingButton recordingId={recording.id} />
        )}
      </div>
      {recording.chunks.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          This recording has no stored events.
        </p>
      ) : (
        <SessionReplayPlayer
          recordingId={recording.id}
          chunkSeqs={recording.chunks.map((chunk) => chunk.seq)}
          initialArea={initialArea}
          initialTimestampMs={initialTimestampMs}
          viewport={{
            width: recording.viewportWidth || 1280,
            height: recording.viewportHeight || 720,
          }}
        />
      )}
    </div>
  );
}
