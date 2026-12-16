import { AttemptDetailView } from "@/components/stats/attempt-detail-view";

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; studentId: string; attemptId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <AttemptDetailView
      params={params}
      searchParams={searchParams}
      audience="admin"
    />
  );
}
