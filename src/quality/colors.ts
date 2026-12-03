/** One fixed color per quality label, so a tile's border/badge and the label
 * buttons tell the same story at a glance.
 *
 * - The default labels have hand-picked colors.
 * - Any other label (a `?qc-labels=` name, or one already saved in the
 *   browser) starts from a hue derived from its text, so the same name lands
 *   on the same color in every session.
 * - Labels that would land too close to another label's hue are nudged to the
 *   nearest free hue. Nudging only depends on the *set* of labels (processed
 *   in alphabetical order), never on their order in the URL.
 * - Hues near yellow are skipped: yellow is the "selected" outline.
 * All colors are light enough for dark badge text. */
const KNOWN_LABEL_COLORS: Record<string, { color: string; hue: number }> = {
  good: { color: '#4fbf7f', hue: 147 }, // green
  'out-of-focus': { color: '#a98bf0', hue: 258 }, // purple
  debris: { color: '#e5566d', hue: 351 }, // red
};

const MIN_HUE_GAP = 24; // degrees between two labels' hues, when there is room
const YELLOW_START = 35; // reserved for the selection outline
const YELLOW_END = 70;

function labelKey(label: string): string {
  return label.trim().toLowerCase();
}

/** FNV-1a: tiny, stable across sessions and browsers. */
function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

function hueColor(hue: number): string {
  return `hsl(${hue} 62% 62%)`;
}

const USABLE_HUES = Array.from({ length: 360 }, (_, hue) => hue).filter(
  (hue) => hue < YELLOW_START || hue > YELLOW_END,
);

function knownHues(): number[] {
  return Object.values(KNOWN_LABEL_COLORS).map((known) => known.hue);
}

/** Picks the hue for one label: its own hash hue if it is free, otherwise the
 * closest usable hue that keeps `MIN_HUE_GAP` from every taken hue, otherwise
 * (more labels than room) the hue farthest from all the others. */
function pickHue(preferred: number, taken: number[]): number {
  const gapTo = (hue: number) =>
    taken.length ? Math.min(...taken.map((t) => hueDistance(hue, t))) : 360;
  const byCloseness = [...USABLE_HUES].sort(
    (a, b) => hueDistance(a, preferred) - hueDistance(b, preferred) || a - b,
  );
  const free = byCloseness.find((hue) => gapTo(hue) >= MIN_HUE_GAP);
  if (free !== undefined) return free;
  return byCloseness.reduce((best, hue) => (gapTo(hue) > gapTo(best) ? hue : best));
}

/** Returns a lookup from label to color for the given label set. Labels that
 * are not in the set still get their own stable hash color, so lookups never
 * fail. */
export function qualityLabelColors(labels: Iterable<string>): (label: string) => string {
  const assigned = new Map<string, string>();
  const taken = knownHues();
  const custom = [...new Set([...labels].map(labelKey).filter(Boolean))]
    .filter((key) => !(key in KNOWN_LABEL_COLORS))
    .sort();
  for (const key of custom) {
    const hue = pickHue(hashText(key) % 360, taken);
    taken.push(hue);
    assigned.set(key, hueColor(hue));
  }
  return (label) => {
    const key = labelKey(label);
    return (
      KNOWN_LABEL_COLORS[key]?.color ??
      assigned.get(key) ??
      hueColor(pickHue(hashText(key) % 360, knownHues()))
    );
  };
}

/** Color for a single label on its own (no knowledge of the other labels). */
export function qualityLabelColor(label: string): string {
  return qualityLabelColors([label])(label);
}
