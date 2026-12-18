// Client-safe parameter types and URL builder for /admin/usage.
import type { TagFilterMatchMode } from "@/lib/research-annotations";

export const USAGE_KINDS = {
  results: "Completed quizzes",
  attempts: "In-progress quizzes",
  practice: "Practice attempts",
  simulations: "Simulation sessions",
  materials: "Learning material views",
} as const;

export type UsageKind = keyof typeof USAGE_KINDS;

export type AdminUsageUrlParams = {
  kind?: UsageKind | string;
  q?: string;
  classId?: string;
  studentId?: string;
  tagIds?: readonly string[];
  tagMatch?: TagFilterMatchMode;
  hasDescription?: boolean;
  page?: number;
};

export function buildAdminUsageSearchParams(
  params: AdminUsageUrlParams,
): URLSearchParams {
  const sp = new URLSearchParams();
  if (params.kind && params.kind !== "results") {
    sp.set("kind", params.kind);
  }
  if (params.q?.trim()) {
    sp.set("q", params.q.trim());
  }
  if (params.classId) {
    sp.set("classId", params.classId);
  }
  if (params.studentId) {
    sp.set("studentId", params.studentId);
  }
  if (params.tagIds && params.tagIds.length > 0) {
    sp.set("tagId", params.tagIds.join(","));
    if (params.tagMatch && params.tagMatch !== "any") {
      sp.set("tagMatch", params.tagMatch);
    }
  }
  if (params.hasDescription) {
    sp.set("hasDescription", "1");
  }
  if (params.page && params.page > 1) {
    sp.set("page", String(params.page));
  }
  return sp;
}

export function buildAdminUsageHref(params: AdminUsageUrlParams): string {
  const qs = buildAdminUsageSearchParams(params).toString();
  return qs ? `/admin/usage?${qs}` : "/admin/usage";
}
