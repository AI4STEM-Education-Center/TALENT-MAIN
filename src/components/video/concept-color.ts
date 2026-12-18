/** Stable chart-palette hue per concept label (timeline + inspector). */
const CONCEPT_HUES = [
  "var(--viz-series-1)",
  "var(--viz-series-2)",
  "var(--viz-series-3)",
  "var(--viz-series-4)",
  "var(--viz-series-5, #d6589f)",
];

export function conceptColor(concept: string): string {
  let h = 0;
  for (const ch of concept) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CONCEPT_HUES[h % CONCEPT_HUES.length];
}
