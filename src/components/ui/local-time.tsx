"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  formatTimestamp,
  type TimeFormat,
  type TimestampValue,
} from "@/lib/format-date";

const noopSubscribe = () => () => {};

/**
 * `true` once running in the browser after hydration. The server snapshot is
 * `false`, so SSR and the hydration pass agree, then React re-renders with the
 * browser value.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

/**
 * Formatter bound to the viewer's time zone. Before hydration (and on the
 * server) it formats in UTC so the markup is deterministic; afterwards it uses
 * the browser's zone. Values with a clock time always carry the zone label.
 */
export function useLocalTimeFormat() {
  const isClient = useIsClient();
  return useCallback(
    (value: TimestampValue, format: TimeFormat = "dateTime") =>
      formatTimestamp(value, format, isClient ? undefined : "UTC"),
    [isClient],
  );
}

/**
 * A timestamp in the viewer's local time zone, e.g. "Dec 4, 2026, 9:05 AM EST".
 * Safe in server components.
 */
export function LocalTime({
  value,
  format = "dateTime",
  className,
}: {
  value: TimestampValue;
  format?: TimeFormat;
  className?: string;
}) {
  const fmt = useLocalTimeFormat();
  const date = value instanceof Date ? value : new Date(value);
  const valid = !Number.isNaN(date.getTime());
  return (
    <time
      dateTime={valid ? date.toISOString() : undefined}
      className={className}
      suppressHydrationWarning
    >
      {fmt(value, format)}
    </time>
  );
}
