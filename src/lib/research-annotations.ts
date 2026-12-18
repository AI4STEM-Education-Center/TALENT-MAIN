// Pure, client-safe domain types, validation helpers, and Tailwind v4 literal
// style maps for research tags and annotations (students + usage records).

export const RESEARCH_ANNOTATION_TARGET_TYPES = [
  "STUDENT",
  "USAGE_QUIZ_ATTEMPT",
  "USAGE_PRACTICE",
  "USAGE_SIMULATION",
  "USAGE_MATERIAL",
] as const;

export type ResearchAnnotationTargetType =
  (typeof RESEARCH_ANNOTATION_TARGET_TYPES)[number];

export const RESEARCH_USAGE_KINDS = [
  "results",
  "attempts",
  "practice",
  "simulations",
  "materials",
] as const;

export type ResearchUsageKind = (typeof RESEARCH_USAGE_KINDS)[number];

export function usageKindToTargetType(
  kind: ResearchUsageKind,
): ResearchAnnotationTargetType {
  switch (kind) {
    case "results":
    case "attempts":
      return "USAGE_QUIZ_ATTEMPT";
    case "practice":
      return "USAGE_PRACTICE";
    case "simulations":
      return "USAGE_SIMULATION";
    case "materials":
      return "USAGE_MATERIAL";
  }
}

export function isResearchAnnotationTargetType(
  value: unknown,
): value is ResearchAnnotationTargetType {
  return (
    typeof value === "string" &&
    (RESEARCH_ANNOTATION_TARGET_TYPES as readonly string[]).includes(value)
  );
}

export const RESEARCH_TAG_COLORS = [
  "slate",
  "blue",
  "emerald",
  "amber",
  "rose",
  "violet",
  "cyan",
  "orange",
] as const;

export type ResearchTagColor = (typeof RESEARCH_TAG_COLORS)[number];

export function isResearchTagColor(value: unknown): value is ResearchTagColor {
  return (
    typeof value === "string" &&
    (RESEARCH_TAG_COLORS as readonly string[]).includes(value)
  );
}

export function normalizeTagColor(value: unknown): ResearchTagColor {
  return isResearchTagColor(value) ? value : "slate";
}

export const RESEARCH_TAG_COLOR_LABELS: Record<ResearchTagColor, string> = {
  slate: "Slate",
  blue: "Blue",
  emerald: "Emerald",
  amber: "Amber",
  rose: "Rose",
  violet: "Violet",
  cyan: "Cyan",
  orange: "Orange",
};

/** Complete literal Tailwind v4 utility strings so JIT purging keeps every variant. */
export const RESEARCH_TAG_BADGE_CLASSES: Record<ResearchTagColor, string> = {
  slate:
    "border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-300",
  blue: "border-blue-500/30 bg-blue-500/15 text-blue-700 dark:text-blue-300",
  emerald:
    "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  amber:
    "border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300",
  rose: "border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-300",
  violet:
    "border-violet-500/30 bg-violet-500/15 text-violet-700 dark:text-violet-300",
  cyan: "border-cyan-500/30 bg-cyan-500/15 text-cyan-800 dark:text-cyan-300",
  orange:
    "border-orange-500/30 bg-orange-500/15 text-orange-800 dark:text-orange-300",
};

export const RESEARCH_TAG_ACTIVE_FILTER_CLASSES: Record<
  ResearchTagColor,
  string
> = {
  slate: "border-slate-600 bg-slate-600 text-white dark:bg-slate-500",
  blue: "border-blue-600 bg-blue-600 text-white dark:bg-blue-500",
  emerald: "border-emerald-600 bg-emerald-600 text-white dark:bg-emerald-500",
  amber: "border-amber-600 bg-amber-600 text-white dark:bg-amber-500",
  rose: "border-rose-600 bg-rose-600 text-white dark:bg-rose-500",
  violet: "border-violet-600 bg-violet-600 text-white dark:bg-violet-500",
  cyan: "border-cyan-600 bg-cyan-600 text-white dark:bg-cyan-500",
  orange: "border-orange-600 bg-orange-600 text-white dark:bg-orange-500",
};

export const RESEARCH_TAG_SWATCH_CLASSES: Record<ResearchTagColor, string> = {
  slate: "bg-slate-500",
  blue: "bg-blue-500",
  emerald: "bg-emerald-500",
  amber: "bg-amber-500",
  rose: "bg-rose-500",
  violet: "bg-violet-500",
  cyan: "bg-cyan-500",
  orange: "bg-orange-500",
};

export const MAX_TAG_NAME_LENGTH = 50;
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_TAGS_PER_ANNOTATION = 25;
export const MAX_SELECTED_TAGS = 20;
export const MAX_ANNOTATION_ID_LENGTH = 64;

export function normalizeTagName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

export function normalizeTagKey(raw: string): string {
  return normalizeTagName(raw).normalize("NFC").toLowerCase();
}

export function hasTagControlChars(raw: string): boolean {
  return /[\u0000-\u001F\u007F]/.test(raw);
}

export function normalizeDescription(raw: string): string {
  return raw.trim();
}

export function normalizeDescriptionSearch(raw: string): string {
  return raw.trim().normalize("NFC").toLowerCase();
}

export function hasNullByte(raw: string): boolean {
  return raw.includes("\u0000");
}

export function sanitizeSearchQuery(raw: string): string {
  return raw.replaceAll("\u0000", "").trim();
}

export type ResearchTagSummary = {
  id: string;
  name: string;
  color: ResearchTagColor;
};

export type ResearchTagFilterOption = ResearchTagSummary & {
  count: number;
  studentCount: number;
  usageCount: number;
};

export type ResearchAnnotationSummary = {
  description: string;
  tags: ResearchTagSummary[];
  /** Monotonic revision token (`"<annotationId>:<version>"`, or null when empty). */
  revision: string | null;
  updatedAt: string | null;
};

export function emptyAnnotationSummary(): ResearchAnnotationSummary {
  return {
    description: "",
    tags: [],
    revision: null,
    updatedAt: null,
  };
}

export type TagFilterMatchMode = "any" | "all";

export function parseTagIdList(
  rawValues: readonly string[],
  options: { strict?: boolean; maxItems?: number } = {},
): { ok: true; value: string[] } | { ok: false; error: string } {
  const strict = options.strict ?? false;
  const maxItems = options.maxItems ?? MAX_SELECTED_TAGS;
  const out: string[] = [];
  const seen = new Set<string>();

  for (const chunk of rawValues) {
    for (const part of chunk.split(",")) {
      const trimmed = part.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      if (trimmed.length > MAX_ANNOTATION_ID_LENGTH) {
        if (strict) return { ok: false, error: "Invalid tagId." };
        continue;
      }
      seen.add(trimmed);
      out.push(trimmed);
    }
  }

  if (strict && out.length > maxItems) {
    return { ok: false, error: `Select at most ${maxItems} tags.` };
  }

  return { ok: true, value: out.slice(0, maxItems) };
}
