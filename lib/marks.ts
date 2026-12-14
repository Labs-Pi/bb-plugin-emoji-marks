// Shared, dependency-free logic for Emoji Marks: the data shapes, the emoji
// check, how a mark's placement is resolved, and the CSS the app injects.
// Imported by both server.ts and app.tsx, so it must stay free of Node and
// DOM APIs.

/** Where a thread's emoji is drawn in the sidebar row. */
export type Placement = "icon" | "title";
/** A stored placement; "default" defers to the palette entry, then the setting. */
export type PlacementChoice = Placement | "default";

export interface PaletteEntry {
  emoji: string;
  /** What the emoji stands for; agents read it to pick one. */
  label: string;
  placement: PlacementChoice;
}

export interface ThreadMark {
  emoji: string;
  placement: PlacementChoice;
}

export interface ProjectMark {
  emoji: string;
}

export interface ResolvedThreadMark {
  emoji: string;
  placement: Placement;
}

export const DEFAULT_PALETTE: readonly PaletteEntry[] = [
  { emoji: "🐛", label: "Bug fix, debugging", placement: "default" },
  { emoji: "✨", label: "New feature", placement: "default" },
  { emoji: "🧹", label: "Refactoring, cleanup", placement: "default" },
  { emoji: "🔎", label: "Research, code reading", placement: "default" },
  { emoji: "📝", label: "Writing, docs, posts", placement: "default" },
  { emoji: "🎨", label: "Design, UI, layout", placement: "default" },
  { emoji: "🧪", label: "Tests, experiments", placement: "default" },
  { emoji: "👀", label: "Review", placement: "default" },
  { emoji: "🚀", label: "Deploy, release, infrastructure", placement: "default" },
  { emoji: "📊", label: "Data, analytics", placement: "default" },
  { emoji: "🧩", label: "Plugins, integrations, setup", placement: "default" },
  { emoji: "🗺️", label: "Planning, architecture", placement: "default" },
  { emoji: "💬", label: "Question, discussion", placement: "title" },
];

export const PALETTE_MAX_ENTRIES = 60;
export const LABEL_MAX_LENGTH = 80;

const EMOJI_PATTERN =
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
// Control and format characters that have no place in a single emoji, apart
// from the joiners and variation selectors emoji sequences are built from.
const FORBIDDEN_PATTERN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u;

function graphemeCount(value: string): number {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    });
    let count = 0;
    for (const _segment of segmenter.segment(value)) count += 1;
    return count;
  }
  return Array.from(value).length > 8 ? 2 : 1;
}

/**
 * Returns the trimmed emoji when `value` is exactly one emoji (one grapheme
 * cluster that contains a pictographic character), else null.
 */
export function parseEmoji(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const emoji = value.trim();
  if (emoji === "" || emoji.length > 32) return null;
  if (FORBIDDEN_PATTERN.test(emoji)) return null;
  if (!EMOJI_PATTERN.test(emoji)) return null;
  if (graphemeCount(emoji) !== 1) return null;
  return emoji;
}

export function isPlacementChoice(value: unknown): value is PlacementChoice {
  return value === "default" || value === "icon" || value === "title";
}

/** Drops malformed entries and duplicate emoji; never throws. */
export function sanitizePalette(value: unknown): PaletteEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const entries: PaletteEntry[] = [];
  for (const raw of value) {
    if (entries.length >= PALETTE_MAX_ENTRIES) break;
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const emoji = parseEmoji(record.emoji);
    if (emoji === null || seen.has(emoji)) continue;
    seen.add(emoji);
    entries.push({
      emoji,
      label:
        typeof record.label === "string"
          ? record.label.trim().slice(0, LABEL_MAX_LENGTH)
          : "",
      placement: isPlacementChoice(record.placement)
        ? record.placement
        : "default",
    });
  }
  return entries;
}

export function sanitizeThreadMark(value: unknown): ThreadMark | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const emoji = parseEmoji(record.emoji);
  if (emoji === null) return null;
  return {
    emoji,
    placement: isPlacementChoice(record.placement)
      ? record.placement
      : "default",
  };
}

export function sanitizeProjectMark(value: unknown): ProjectMark | null {
  if (typeof value !== "object" || value === null) return null;
  const emoji = parseEmoji((value as Record<string, unknown>).emoji);
  return emoji === null ? null : { emoji };
}

/**
 * A mark's own placement wins, then the palette entry for its emoji, then the
 * plugin setting.
 */
export function resolvePlacement(
  mark: ThreadMark,
  palette: readonly PaletteEntry[],
  defaultPlacement: Placement,
): Placement {
  if (mark.placement !== "default") return mark.placement;
  const entry = palette.find((candidate) => candidate.emoji === mark.emoji);
  if (entry !== undefined && entry.placement !== "default") {
    return entry.placement;
  }
  return defaultPlacement;
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;

/** Ids are interpolated into selectors, so anything unusual is refused. */
export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_PATTERN.test(value);
}

/** A CSS string literal for `content`, every code point escaped. */
export function cssString(value: string): string {
  let escaped = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0xfffd;
    escaped += `\\${codePoint.toString(16).padStart(6, "0")}`;
  }
  return `"${escaped}"`;
}

function attributeList(attribute: string, ids: readonly string[]): string {
  return ids.map((id) => `[${attribute}="${id}"]`).join(",");
}

function groupIds<Mark>(
  marks: ReadonlyMap<string, Mark>,
  keyOf: (mark: Mark) => string,
): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const [id, mark] of marks) {
    if (!isSafeId(id)) continue;
    const key = keyOf(mark);
    const ids = groups.get(key);
    if (ids === undefined) groups.set(key, [id]);
    else ids.push(id);
  }
  return groups;
}

// bb's sidebar row is a <span> whose direct child is the row link
// <a data-sidebar-thread-id>; the agent icon inside it is
// <span data-sidebar-thread-provider> and the title is .bb-thread-title.
// A project's header is the first row under <div data-sidebar-project-id>.
const NBSP = "\u00a0";

/**
 * The stylesheet that draws every mark. Threads sharing an emoji and a
 * placement share one rule, so the sheet grows with the palette, not with
 * the thread count.
 */
export function buildStylesheet(input: {
  threads: ReadonlyMap<string, ResolvedThreadMark>;
  projects: ReadonlyMap<string, ProjectMark>;
}): string {
  const rules: string[] = [];
  const threadGroups = groupIds(
    input.threads,
    (mark) => `${mark.placement}\u0000${mark.emoji}`,
  );
  for (const [key, ids] of threadGroups) {
    const [placement, emoji] = key.split("\u0000") as [Placement, string];
    const row = `span:has(> a:is(${attributeList("data-sidebar-thread-id", ids)}))`;
    const titleContent = cssString(`${emoji}${NBSP}`);
    if (placement === "icon") {
      rules.push(
        `${row} [data-sidebar-thread-provider] > * { visibility: hidden; }`,
        `${row} [data-sidebar-thread-provider]::after { content: ${cssString(emoji)}; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 13px; line-height: 1; color: var(--foreground, inherit); }`,
        // Rows drawn without an agent icon still show the mark, in the title.
        `${row}:not(:has([data-sidebar-thread-provider])) .bb-thread-title::before { content: ${titleContent}; }`,
      );
    } else {
      rules.push(
        `${row} .bb-thread-title::before { content: ${titleContent}; }`,
      );
    }
  }
  const projectGroups = groupIds(input.projects, (mark) => mark.emoji);
  for (const [emoji, ids] of projectGroups) {
    const project = `:is(${attributeList("data-sidebar-project-id", ids)})`;
    rules.push(
      `${project} > [data-sidebar-rename-row] > [data-sidebar-sticky-tier="label"] > span > span[title]::before { content: ${cssString(`${emoji}${NBSP}`)}; }`,
    );
  }
  return rules.join("\n");
}
