import Link from "next/link";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  RESEARCH_TAG_ACTIVE_FILTER_CLASSES,
  RESEARCH_TAG_BADGE_CLASSES,
  type ResearchTagSummary,
} from "@/lib/research-annotations";

export function ResearchTagBadge({
  tag,
  href,
  active,
  disabled,
  onClick,
  onRemove,
  count,
  className,
}: {
  tag: ResearchTagSummary;
  href?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onRemove?: () => void;
  count?: number;
  className?: string;
}) {
  const colorClasses = active
    ? RESEARCH_TAG_ACTIVE_FILTER_CLASSES[tag.color]
    : RESEARCH_TAG_BADGE_CLASSES[tag.color];

  const baseClasses = cn(
    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight transition-colors",
    colorClasses,
    className,
  );

  if (href) {
    return (
      <Link
        href={href}
        aria-label={`Filter by tag ${tag.name}`}
        className={cn(baseClasses, "hover:opacity-85")}
      >
        <span className="truncate max-w-36">{tag.name}</span>
        {count !== undefined && (
          <span className="tabular-nums opacity-75">{count}</span>
        )}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        disabled={disabled}
        aria-pressed={active}
        onClick={onClick}
        className={cn(
          baseClasses,
          disabled
            ? "cursor-not-allowed opacity-50"
            : "cursor-pointer hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        <span className="truncate max-w-40">{tag.name}</span>
        {count !== undefined && (
          <span className="tabular-nums opacity-75">{count}</span>
        )}
      </button>
    );
  }

  return (
    <span className={baseClasses}>
      <span className="truncate max-w-36">{tag.name}</span>
      {count !== undefined && (
        <span className="tabular-nums opacity-75">{count}</span>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove tag ${tag.name}`}
          onClick={onRemove}
          className="ml-0.5 rounded-full p-0.5 hover:bg-black/10 dark:hover:bg-white/15"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}
