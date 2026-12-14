// bb-plugin-emoji-marks — frontend.
//
// Three surfaces share one read of the server's state:
//   - an app overlay that renders a <style> element drawing every mark onto
//     bb's own sidebar rows (bb has no slot for a row's agent icon or a
//     project header, so the marks are drawn with CSS keyed on row ids);
//   - two thread-menu actions, to pick an emoji and where it shows by hand;
//   - a settings section with the palette and the project emoji.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as THREAD_ACTION_GROUPS,
  experimental_showErrorToast as showErrorToast,
  experimental_useSidebarThreads as useSidebarThreads,
  useRealtime,
  useRpc,
  type PluginRpcClient,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmojiPicker } from "@/components/emoji-picker";
import {
  LABEL_MAX_LENGTH,
  PALETTE_MAX_ENTRIES,
  buildStylesheet,
  parseEmoji,
  type PaletteEntry,
  type PlacementChoice,
  type ProjectMark,
  type ResolvedThreadMark,
} from "@/lib/marks";

type Contract = typeof rpcContract;
type MarksState = PluginRpcResult<Contract["state"]>;
type Rpc = PluginRpcClient<Contract>;

const PLACEMENT_LABELS: Record<PlacementChoice, string> = {
  default: "Default",
  icon: "Agent icon",
  title: "Before title",
};
const PLACEMENT_ORDER: readonly PlacementChoice[] = ["default", "icon", "title"];

/** The server's state, refetched on its "changed" signal. */
function useMarksState(): { rpc: Rpc; state: MarksState | null } {
  const rpc = useRpc<Contract>();
  const [state, setState] = useState<MarksState | null>(null);
  const refetch = useCallback(() => {
    rpc.call("state").then(setState, () => {
      // Keep the last good state; the next signal retries.
    });
  }, [rpc]);
  useEffect(() => {
    refetch();
  }, [refetch]);
  useRealtime("changed", refetch);
  return { rpc, state };
}

function reportError(error: unknown, fallbackMessage: string): void {
  showErrorToast({ error, fallbackMessage });
}

// ── Drawing ─────────────────────────────────────────────────────────────

function MarksStyle() {
  const { state } = useMarksState();
  const sidebar = useSidebarThreads();
  // A signature of the visible thread ids, so the sheet is rebuilt when the
  // set of threads changes and not on every status tick.
  const visibleIds = sidebar.threads.map((thread) => thread.id).join(",");
  const css = useMemo(() => {
    if (state === null) return "";
    const visible = new Set(visibleIds === "" ? [] : visibleIds.split(","));
    const threads = new Map<string, ResolvedThreadMark>();
    for (const [id, mark] of Object.entries(state.threads)) {
      if (visible.has(id)) {
        threads.set(id, { emoji: mark.emoji, placement: mark.placement });
      }
    }
    const projects = new Map<string, ProjectMark>(
      Object.entries(state.projects),
    );
    return buildStylesheet({ threads, projects });
  }, [state, visibleIds]);
  return css === "" ? null : <style data-emoji-marks="">{css}</style>;
}

// ── Thread menu actions ─────────────────────────────────────────────────

interface ActionData {
  rpc: Rpc;
  state: MarksState | null;
}

function useActionData(): ActionData {
  return useMarksState();
}

function setThreadMark(
  rpc: Rpc,
  threadIds: readonly string[],
  emoji: string | null,
  placement?: PlacementChoice,
): Promise<void> {
  return rpc
    .call("set_marks", {
      changes: threadIds.map((id) => ({
        target: "thread" as const,
        id,
        emoji,
        ...(placement === undefined ? {} : { placement }),
      })),
    })
    .then(
      () => undefined,
      (error: unknown) => reportError(error, "Could not change the emoji."),
    );
}

const CLEAR_CHOICE = "clear";

function emojiAction(
  data: ActionData,
  threadIds: readonly string[],
) {
  const { rpc, state } = data;
  if (state === null) return null;
  const current =
    threadIds.length === 1 ? (state.threads[threadIds[0]!]?.emoji ?? null) : null;
  const anyMarked = threadIds.some((id) => state.threads[id] !== undefined);
  const items = state.palette.map((entry) => ({
    id: entry.emoji,
    label: entry.label === "" ? entry.emoji : `${entry.emoji}  ${entry.label}`,
    selected: entry.emoji === current,
  }));
  if (current !== null && !items.some((item) => item.id === current)) {
    items.unshift({ id: current, label: current, selected: true });
  }
  if (anyMarked) {
    items.push({ id: CLEAR_CHOICE, label: "Remove emoji", selected: false });
  }
  if (items.length === 0) return null;
  return {
    label: "Emoji",
    ...(current === null ? {} : { detail: current }),
    icon: "emoji-marks/smile",
    choices: {
      heading: "Thread emoji",
      items,
    },
    run: ({ value }: { value?: string }) => {
      if (value === undefined) return;
      return setThreadMark(
        rpc,
        threadIds,
        value === CLEAR_CHOICE ? null : value,
      );
    },
  };
}

function placementAction(
  data: ActionData,
  threadIds: readonly string[],
) {
  const { rpc, state } = data;
  if (state === null) return null;
  const marked = threadIds.filter((id) => state.threads[id] !== undefined);
  if (marked.length === 0) return null;
  const current =
    marked.length === 1 ? state.threads[marked[0]!]!.choice : null;
  return {
    label: "Emoji place",
    ...(current === null ? {} : { detail: PLACEMENT_LABELS[current] }),
    icon: "Pin",
    choices: {
      heading: "Where the emoji shows",
      items: PLACEMENT_ORDER.map((choice) => ({
        id: choice,
        label: PLACEMENT_LABELS[choice],
        selected: choice === current,
      })),
    },
    run: ({ value }: { value?: string }) => {
      if (value !== "default" && value !== "icon" && value !== "title") return;
      const placement: PlacementChoice = value;
      const changes = marked.map((id) => ({
        target: "thread" as const,
        id,
        emoji: state.threads[id]!.emoji,
        placement,
      }));
      return rpc.call("set_marks", { changes }).then(
        () => undefined,
        (error: unknown) => reportError(error, "Could not change the place."),
      );
    },
  };
}

// ── Settings ────────────────────────────────────────────────────────────

function PaletteEditor({ rpc, state }: { rpc: Rpc; state: MarksState }) {
  const [draft, setDraft] = useState<PaletteEntry[]>(state.palette);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  // Follow the server while the user has no unsaved edits.
  useEffect(() => {
    if (!dirty) setDraft(state.palette);
  }, [state.palette, dirty]);

  const edit = (index: number, patch: Partial<PaletteEntry>) => {
    setDirty(true);
    setDraft((entries) =>
      entries.map((entry, position) =>
        position === index ? { ...entry, ...patch } : entry,
      ),
    );
  };
  const emojis = draft.map((entry) => parseEmoji(entry.emoji));
  const problem = emojis.some((emoji) => emoji === null)
    ? "Every row needs an emoji."
    : new Set(emojis).size !== emojis.length
      ? "An emoji appears twice."
      : null;

  const save = () => {
    if (problem !== null || saving) return;
    setSaving(true);
    rpc
      .call("set_palette", {
        palette: draft.map((entry) => ({
          emoji: entry.emoji.trim(),
          label: entry.label.trim(),
          placement: entry.placement,
        })),
      })
      .then(
        () => setDirty(false),
        (error: unknown) => reportError(error, "Could not save the palette."),
      )
      .finally(() => setSaving(false));
  };
  const reset = () => {
    setSaving(true);
    rpc
      .call("reset_palette")
      .then(
        () => setDirty(false),
        (error: unknown) => reportError(error, "Could not reset the palette."),
      )
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        What each emoji stands for and where it shows. Agents pick from this
        list; Default follows the setting above.
      </p>
      <ul className="flex flex-col gap-1.5">
        {draft.map((entry, index) => (
          <li key={index} className="flex items-center gap-2">
            <EmojiPicker
              value={entry.emoji}
              label="Emoji"
              invalid={dirty && emojis[index] === null}
              onPick={(emoji) => {
                if (emoji !== null) edit(index, { emoji });
              }}
            />
            <Input
              value={entry.label}
              maxLength={LABEL_MAX_LENGTH}
              onChange={(event) => edit(index, { label: event.target.value })}
              placeholder="When to use it"
              aria-label="When to use it"
              className="h-8 min-w-0 flex-1"
            />
            <Select
              value={entry.placement}
              onValueChange={(value) =>
                edit(index, { placement: value as PlacementChoice })
              }
            >
              <SelectTrigger
                aria-label="Where it shows"
                className="h-8 w-48 shrink-0 gap-2 max-md:w-36"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {PLACEMENT_ORDER.map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {PLACEMENT_LABELS[choice]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={`Remove ${entry.emoji}`}
              onClick={() => {
                setDirty(true);
                setDraft((entries) =>
                  entries.filter((_, position) => position !== index),
                );
              }}
            >
              <Icon name="Trash2" className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      {problem !== null && dirty ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={draft.length >= PALETTE_MAX_ENTRIES}
          onClick={() => {
            setDirty(true);
            setDraft((entries) => [
              ...entries,
              { emoji: "", label: "", placement: "default" },
            ]);
          }}
        >
          <Icon name="Plus" className="size-4" />
          Add
        </Button>
        <Button
          size="sm"
          disabled={!dirty || problem !== null || saving}
          onClick={save}
        >
          Save
        </Button>
        {dirty ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => {
              setDirty(false);
              setDraft(state.palette);
            }}
          >
            Discard
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto text-muted-foreground"
          disabled={saving}
          onClick={reset}
        >
          Reset to defaults
        </Button>
      </div>
    </div>
  );
}

type ProjectRow = PluginRpcResult<Contract["projects"]>["projects"][number];

function ProjectEmojiRow({
  rpc,
  project,
  suggestions,
}: {
  rpc: Rpc;
  project: ProjectRow;
  suggestions: readonly string[];
}) {
  // Shown at once; the server's "changed" signal then confirms or reverts it.
  const [emoji, setEmoji] = useState(project.emoji);
  useEffect(() => {
    setEmoji(project.emoji);
  }, [project.emoji]);
  const pick = (next: string | null) => {
    if (next === emoji) return;
    setEmoji(next);
    rpc
      .call("set_marks", {
        changes: [{ target: "project", id: project.id, emoji: next }],
      })
      .catch((error: unknown) => {
        setEmoji(project.emoji);
        reportError(error, "Could not save the project emoji.");
      });
  };
  return (
    <li className="flex items-center gap-2">
      <EmojiPicker
        value={emoji}
        label={`Emoji for ${project.name}`}
        suggestions={suggestions}
        allowClear
        onPick={pick}
      />
      <span className="min-w-0 flex-1 truncate text-sm">{project.name}</span>
    </li>
  );
}

function ProjectsEditor({ rpc, state }: { rpc: Rpc; state: MarksState }) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    rpc.call("projects").then(
      (result) => {
        if (!cancelled) setProjects(result.projects);
      },
      () => {
        if (!cancelled) setProjects([]);
      },
    );
    return () => {
      cancelled = true;
    };
    // Refetch whenever the marks change, so an agent's pick shows up here.
  }, [rpc, state.projects]);
  const suggestions = useMemo(
    () => state.palette.map((entry) => entry.emoji),
    [state.palette],
  );
  if (projects === null) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        A project's emoji shows before its name in the sidebar.
      </p>
      <ul className="flex flex-col gap-1.5">
        {projects.map((project) => (
          <ProjectEmojiRow
            key={project.id}
            rpc={rpc}
            project={project}
            suggestions={suggestions}
          />
        ))}
      </ul>
    </div>
  );
}

function PaletteSection() {
  const { rpc, state } = useMarksState();
  if (state === null) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  return <PaletteEditor rpc={rpc} state={state} />;
}

function ProjectsSection() {
  const { rpc, state } = useMarksState();
  if (state === null) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  return <ProjectsEditor rpc={rpc} state={state} />;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "marks-style", component: MarksStyle });

  app.slots.experimental_threadAction<ActionData>({
    id: "emoji",
    title: "Emoji",
    icon: "emoji-marks/smile",
    group: THREAD_ACTION_GROUPS.organize,
    order: 80,
    useData: useActionData,
    item: ({ thread, data }) => emojiAction(data, [thread.id]),
    experimental_bulkItem: ({ threads, data }) =>
      emojiAction(
        data,
        threads.map((thread) => thread.id),
      ),
  });
  app.slots.experimental_threadAction<ActionData>({
    id: "emoji-placement",
    title: "Emoji place",
    icon: "Pin",
    group: THREAD_ACTION_GROUPS.organize,
    order: 81,
    useData: useActionData,
    item: ({ thread, data }) => placementAction(data, [thread.id]),
    experimental_bulkItem: ({ threads, data }) =>
      placementAction(
        data,
        threads.map((thread) => thread.id),
      ),
  });

  app.slots.settingsSection({
    id: "palette",
    title: "Palette",
    component: PaletteSection,
  });
  app.slots.settingsSection({
    id: "projects",
    title: "Project emoji",
    component: ProjectsSection,
  });
});
