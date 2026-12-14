// A button that shows the current emoji and opens a searchable picker:
// a popover on desktop, a drawer on phones (the vendored Popover decides).
// The emoji table is a separate chunk, loaded the first time a picker opens.
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { EmojiGroup, EmojiRow } from "@/lib/emoji-data";
import { parseEmoji } from "@/lib/marks";
import { cn } from "@/lib/utils";

/**
 * Whether this device draws `emoji` as one color glyph. A missing emoji
 * comes out as a monochrome box, and a missing joined sequence as its parts
 * side by side, so the test looks for color and for a single glyph's width.
 */
function isDrawn(emoji: string): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 32;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return true;
  context.font = "20px sans-serif";
  context.textBaseline = "top";
  context.fillStyle = "#000";
  if (
    context.measureText(emoji).width >
    context.measureText("\u{1F600}").width * 1.4
  ) {
    return false;
  }
  context.fillText(emoji, 2, 4);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let index = 0; index < pixels.length; index += 4) {
    const visible = (pixels[index + 3] ?? 0) > 32;
    const colored =
      (pixels[index] ?? 0) + (pixels[index + 1] ?? 0) + (pixels[index + 2] ?? 0) >
      48;
    if (visible && colored) return true;
  }
  return false;
}

/** Drops the Emoji releases this device has no glyphs for. */
function keepDrawable(groups: readonly EmojiGroup[]): readonly EmojiGroup[] {
  // One probe per release: the first emoji that release introduced.
  const drawable = new Map<number, boolean>();
  for (const group of groups) {
    for (const row of group.emojis) {
      const release = row[3];
      if (release !== undefined && !drawable.has(release)) {
        drawable.set(release, isDrawn(row[0]));
      }
    }
  }
  if (![...drawable.values()].includes(false)) return groups;
  return groups.map((group) => ({
    name: group.name,
    emojis: group.emojis.filter(
      (row) => row[3] === undefined || drawable.get(row[3]) !== false,
    ),
  }));
}

let groupsPromise: Promise<readonly EmojiGroup[]> | null = null;
function loadGroups(): Promise<readonly EmojiGroup[]> {
  groupsPromise ??= import("@/lib/emoji-data").then((module) =>
    keepDrawable(module.EMOJI_GROUPS),
  );
  // A failed load must not be cached, or the picker stays empty for good.
  groupsPromise.catch(() => {
    groupsPromise = null;
  });
  return groupsPromise;
}

const SEARCH_RESULT_LIMIT = 160;
const CELL_CLASS =
  "flex size-8 cursor-pointer items-center justify-center rounded-md text-xl leading-none outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-1 focus-visible:ring-ring";
const GRID_CLASS = "grid grid-cols-8 gap-0.5";

const EmojiGrid = memo(function EmojiGrid({
  emojis,
  onPick,
}: {
  emojis: readonly EmojiRow[];
  onPick: (emoji: string) => void;
}) {
  return (
    <div className={GRID_CLASS}>
      {emojis.map(([emoji, name]) => (
        <button
          key={emoji}
          type="button"
          title={name}
          aria-label={name}
          className={CELL_CLASS}
          onClick={() => onPick(emoji)}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
});

function PickerBody({
  suggestions,
  allowClear,
  onPick,
}: {
  suggestions: readonly string[];
  allowClear: boolean;
  onPick: (emoji: string | null) => void;
}) {
  const [groups, setGroups] = useState<readonly EmojiGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let cancelled = false;
    loadGroups().then(
      (loaded) => {
        if (!cancelled) setGroups(loaded);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  // Typing or pasting an emoji straight into the search field picks it.
  const typedEmoji = parseEmoji(query);
  const results = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
    if (groups === null || words.length === 0) return null;
    const found: EmojiRow[] = [];
    for (const group of groups) {
      for (const row of group.emojis) {
        if (words.every((word) => row[2].includes(word))) {
          found.push(row);
          if (found.length === SEARCH_RESULT_LIMIT) return found;
        }
      }
    }
    return found;
  }, [groups, query]);

  return (
    <div className="flex w-full flex-col gap-2 md:w-72">
      <Input
        ref={searchRef}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          const first = typedEmoji ?? results?.[0]?.[0];
          if (first !== undefined) onPick(first);
        }}
        placeholder="Search: bug, rocket, fire…"
        aria-label="Search emoji"
        className="h-8"
      />
      <div className="max-h-72 overflow-y-auto overscroll-contain pr-1 max-md:max-h-[50vh]">
        {typedEmoji !== null ? (
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
            onClick={() => onPick(typedEmoji)}
          >
            <span className="text-xl leading-none">{typedEmoji}</span>
            Use this emoji
          </button>
        ) : results !== null ? (
          results.length === 0 ? (
            <p className="px-1 py-4 text-center text-sm text-muted-foreground">
              No emoji found
            </p>
          ) : (
            <EmojiGrid emojis={results} onPick={onPick} />
          )
        ) : (
          <div className="flex flex-col gap-2">
            {suggestions.length > 0 ? (
              <section>
                <h4 className="px-1 pb-1 text-xs font-medium text-muted-foreground">
                  Palette
                </h4>
                <div className={GRID_CLASS}>
                  {suggestions.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className={CELL_CLASS}
                      onClick={() => onPick(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {failed ? (
              <p className="px-1 py-4 text-center text-sm text-muted-foreground">
                Could not load the list. Paste an emoji into the search field.
              </p>
            ) : groups === null ? (
              <p className="px-1 py-4 text-center text-sm text-muted-foreground">
                Loading…
              </p>
            ) : (
              groups.map((group) => (
                <section
                  key={group.name}
                  // Off-screen categories skip layout until scrolled to.
                  style={{
                    contentVisibility: "auto",
                    containIntrinsicSize: "auto 320px",
                  }}
                >
                  <h4 className="px-1 pb-1 text-xs font-medium text-muted-foreground">
                    {group.name}
                  </h4>
                  <EmojiGrid emojis={group.emojis} onPick={onPick} />
                </section>
              ))
            )}
          </div>
        )}
      </div>
      {allowClear ? (
        <button
          type="button"
          className="cursor-pointer rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => onPick(null)}
        >
          No emoji
        </button>
      ) : null}
    </div>
  );
}

export function EmojiPicker({
  value,
  onPick,
  label,
  suggestions = [],
  allowClear = false,
  invalid = false,
}: {
  /** The current emoji; empty or null shows a dash. */
  value: string | null;
  /** null means "no emoji" and is only sent when `allowClear` is set. */
  onPick: (emoji: string | null) => void;
  /** Accessible name of the button, such as "Emoji for Acme Shop". */
  label: string;
  /** Shown first, before the full list. */
  suggestions?: readonly string[];
  allowClear?: boolean;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shown = value === null || value === "" ? null : value;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={shown === null ? label : `${label}: ${shown}`}
          aria-invalid={invalid}
          className={cn(
            "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input bg-transparent text-lg leading-none outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring",
            invalid && "border-destructive",
          )}
        >
          {shown ?? <span className="text-sm text-muted-foreground">+</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2" mobileTitle={label}>
        {open ? (
          <PickerBody
            suggestions={suggestions}
            allowClear={allowClear && shown !== null}
            onPick={(emoji) => {
              setOpen(false);
              onPick(emoji);
            }}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
