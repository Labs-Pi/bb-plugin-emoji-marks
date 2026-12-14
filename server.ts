// bb-plugin-emoji-marks — backend.
//
// Keeps one emoji per thread and per project, a user-editable palette that
// says which emoji means what and where it is drawn, and exposes them to
// three callers: the app (RPC), agents (two native tools plus a short
// instruction block), and shells (`bb emoji-marks`). Drawing happens in
// app.tsx; nothing here touches thread titles.
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  DEFAULT_PALETTE,
  LABEL_MAX_LENGTH,
  PALETTE_MAX_ENTRIES,
  isSafeId,
  parseEmoji,
  resolvePlacement,
  sanitizePalette,
  sanitizeProjectMark,
  sanitizeThreadMark,
  type PaletteEntry,
  type Placement,
  type PlacementChoice,
  type ProjectMark,
  type ThreadMark,
} from "./lib/marks";

const placementSchema = z.enum(["icon", "title"]);
const placementChoiceSchema = z.enum(["default", "icon", "title"]);
const emojiSchema = z.string().min(1).max(32);
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);

const paletteEntrySchema = z.object({
  emoji: emojiSchema,
  label: z.string().max(LABEL_MAX_LENGTH),
  placement: placementChoiceSchema,
});

const markChangeSchema = z.object({
  target: z.enum(["thread", "project"]),
  id: idSchema,
  /** null removes the mark. */
  emoji: emojiSchema.nullable(),
  placement: placementChoiceSchema.optional(),
});
type MarkChange = z.infer<typeof markChangeSchema>;

export const rpcContract = defineRpcContract({
  state: {
    input: z.null(),
    output: z.object({
      threads: z.record(
        z.string(),
        z.object({
          emoji: z.string(),
          placement: placementSchema,
          choice: placementChoiceSchema,
        }),
      ),
      projects: z.record(z.string(), z.object({ emoji: z.string() })),
      palette: z.array(paletteEntrySchema),
      defaultPlacement: placementSchema,
    }),
  },
  projects: {
    input: z.null(),
    output: z.object({
      projects: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          emoji: z.string().nullable(),
        }),
      ),
    }),
  },
  set_marks: {
    input: z.object({ changes: z.array(markChangeSchema).min(1).max(200) }),
    output: z.object({ applied: z.number() }),
  },
  set_palette: {
    input: z.object({
      palette: z.array(paletteEntrySchema).max(PALETTE_MAX_ENTRIES),
    }),
    output: z.object({ palette: z.array(paletteEntrySchema) }),
  },
  reset_palette: {
    input: z.null(),
    output: z.object({ palette: z.array(paletteEntrySchema) }),
  },
});

/** Realtime channel app.tsx refetches on. */
const CHANGED = "changed";
const KV_PALETTE = "palette";
const KV_THREADS = "threads";
const KV_PROJECTS = "projects";
/** Past this many thread marks, marks of deleted threads are pruned. */
const PRUNE_THRESHOLD = 2500;
const LIST_PAGE = 200;

const PLACEMENT_TEXT: Record<PlacementChoice, string> = {
  default: "default",
  icon: "icon (replaces the agent icon)",
  title: "title (before the title text)",
};

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    threadPlacement: {
      type: "select",
      label: "Default place for a thread's emoji",
      options: ["icon", "title"],
      experimental_optionLabels: {
        icon: "In place of the agent icon",
        title: "Before the title",
      },
      default: "icon",
    },
    autoThreads: {
      type: "boolean",
      label: "Agents pick an emoji for new threads",
      default: true,
    },
    autoProjects: {
      type: "boolean",
      label: "Agents pick an emoji for a project that has none",
      default: true,
    },
  });

  // Everything is cached in memory because contributeInstructions is
  // synchronous; the kv rows are the durable copy.
  let config = await settings.get();
  settings.onChange((next) => {
    config = next;
    bb.realtime.publish(CHANGED, null);
  });

  const storedPalette = await bb.storage.kv.get<unknown>(KV_PALETTE);
  let palette: PaletteEntry[] =
    storedPalette === undefined
      ? [...DEFAULT_PALETTE]
      : sanitizePalette(storedPalette);

  const threadMarks = new Map<string, ThreadMark>();
  const projectMarks = new Map<string, ProjectMark>();
  const storedThreads = await bb.storage.kv.get<unknown>(KV_THREADS);
  if (typeof storedThreads === "object" && storedThreads !== null) {
    for (const [id, raw] of Object.entries(storedThreads)) {
      const mark = sanitizeThreadMark(raw);
      if (isSafeId(id) && mark !== null) threadMarks.set(id, mark);
    }
  }
  const storedProjects = await bb.storage.kv.get<unknown>(KV_PROJECTS);
  if (typeof storedProjects === "object" && storedProjects !== null) {
    for (const [id, raw] of Object.entries(storedProjects)) {
      const mark = sanitizeProjectMark(raw);
      if (isSafeId(id) && mark !== null) projectMarks.set(id, mark);
    }
  }

  // Writes are chained so two concurrent callers cannot interleave a
  // read-modify-write of the same kv row.
  let writeChain: Promise<void> = Promise.resolve();
  function enqueueWrite(task: () => Promise<void>): Promise<void> {
    const run = writeChain.then(task);
    writeChain = run.catch((error: unknown) => {
      bb.log.error(
        `write failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return run;
  }
  const persistThreads = () =>
    bb.storage.kv.set(KV_THREADS, Object.fromEntries(threadMarks));
  const persistProjects = () =>
    bb.storage.kv.set(KV_PROJECTS, Object.fromEntries(projectMarks));

  async function pruneDeletedThreads(): Promise<void> {
    const ids = [...threadMarks.keys()];
    for (let start = 0; start < ids.length; start += LIST_PAGE) {
      const batch = ids.slice(start, start + LIST_PAGE);
      const alive = new Set<string>();
      for (const archived of [false, true]) {
        const page = await bb.sdk.threads.list({
          threadIds: batch,
          limit: LIST_PAGE,
          includeHidden: true,
          archived,
        });
        for (const thread of page) alive.add(thread.id);
      }
      for (const id of batch) if (!alive.has(id)) threadMarks.delete(id);
    }
  }

  function applyChanges(changes: readonly MarkChange[]): Promise<number> {
    const normalized = changes.map((change) => {
      const emoji = change.emoji === null ? null : parseEmoji(change.emoji);
      if (change.emoji !== null && emoji === null) {
        throw new Error(
          `"${change.emoji}" is not a single emoji. Pass exactly one emoji, such as 🐛.`,
        );
      }
      return { ...change, emoji };
    });
    let applied = 0;
    return enqueueWrite(async () => {
      let threadsDirty = false;
      let projectsDirty = false;
      for (const change of normalized) {
        if (change.target === "thread") {
          if (change.emoji === null) {
            if (threadMarks.delete(change.id)) applied += 1;
          } else {
            threadMarks.set(change.id, {
              emoji: change.emoji,
              placement:
                change.placement ??
                threadMarks.get(change.id)?.placement ??
                "default",
            });
            applied += 1;
          }
          threadsDirty = true;
        } else {
          if (change.emoji === null) {
            if (projectMarks.delete(change.id)) applied += 1;
          } else {
            projectMarks.set(change.id, { emoji: change.emoji });
            applied += 1;
          }
          projectsDirty = true;
        }
      }
      if (threadsDirty) {
        if (threadMarks.size > PRUNE_THRESHOLD) await pruneDeletedThreads();
        await persistThreads();
      }
      if (projectsDirty) await persistProjects();
      bb.realtime.publish(CHANGED, null);
    }).then(() => applied);
  }

  function writePalette(next: PaletteEntry[]): Promise<PaletteEntry[]> {
    return enqueueWrite(async () => {
      palette = next;
      await bb.storage.kv.set(KV_PALETTE, palette);
      bb.realtime.publish(CHANGED, null);
    }).then(() => palette);
  }

  function defaultPlacement(): Placement {
    return config.threadPlacement === "title" ? "title" : "icon";
  }
  function resolve(mark: ThreadMark): Placement {
    return resolvePlacement(mark, palette, defaultPlacement());
  }

  bb.events.on("thread.deleted", ({ thread }) => {
    if (!threadMarks.has(thread.id)) return;
    void enqueueWrite(async () => {
      threadMarks.delete(thread.id);
      await persistThreads();
      bb.realtime.publish(CHANGED, null);
    });
  });

  async function listProjects() {
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      emoji: projectMarks.get(project.id)?.emoji ?? null,
    }));
  }

  bb.rpc.register(rpcContract, {
    state: () => ({
      threads: Object.fromEntries(
        [...threadMarks].map(([id, mark]) => [
          id,
          {
            emoji: mark.emoji,
            placement: resolve(mark),
            choice: mark.placement,
          },
        ]),
      ),
      projects: Object.fromEntries(projectMarks),
      palette,
      defaultPlacement: defaultPlacement(),
    }),
    projects: async () => ({ projects: await listProjects() }),
    set_marks: async ({ changes }) => ({
      applied: await applyChanges(changes),
    }),
    set_palette: async (input) => {
      const next = sanitizePalette(input.palette);
      if (next.length !== input.palette.length) {
        throw new Error(
          "Every palette row needs exactly one emoji, and no emoji may repeat.",
        );
      }
      return { palette: await writePalette(next) };
    },
    reset_palette: async () => ({
      palette: await writePalette([...DEFAULT_PALETTE]),
    }),
  });

  // ── Shared reads for agents and the CLI ────────────────────────────────

  function paletteLines(): string[] {
    return palette.map((entry) => {
      const where =
        entry.placement === "default" ? "" : ` [${entry.placement}]`;
      return `${entry.emoji} ${entry.label}${where}`;
    });
  }

  interface ThreadRow {
    id: string;
    projectId: string;
    title: string;
    emoji: string | null;
    placement: Placement | null;
  }
  async function listThreads(input: {
    projectId?: string;
    unmarkedOnly: boolean;
    archived: boolean;
    limit: number;
    offset: number;
  }): Promise<{ rows: ThreadRow[]; nextOffset: number | null }> {
    const rows: ThreadRow[] = [];
    let offset = input.offset;
    // Page past marked threads so an "unmarked only" page is never short
    // just because the first rows were already marked.
    for (;;) {
      const page = await bb.sdk.threads.list({
        limit: LIST_PAGE,
        offset,
        archived: input.archived,
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
      });
      for (const [index, thread] of page.entries()) {
        const mark = threadMarks.get(thread.id);
        if (input.unmarkedOnly && mark !== undefined) continue;
        rows.push({
          id: thread.id,
          projectId: thread.projectId,
          title: thread.title ?? thread.titleFallback ?? "(untitled)",
          emoji: mark?.emoji ?? null,
          placement: mark === undefined ? null : resolve(mark),
        });
        if (rows.length === input.limit) {
          const consumed = offset + index + 1;
          const more = index + 1 < page.length || page.length === LIST_PAGE;
          return { rows, nextOffset: more ? consumed : null };
        }
      }
      if (page.length < LIST_PAGE) return { rows, nextOffset: null };
      offset += LIST_PAGE;
    }
  }

  function formatThreadRows(rows: readonly ThreadRow[]): string {
    return rows
      .map(
        (row) =>
          `${row.id}  ${row.emoji ?? "—"}  ${row.title.slice(0, 120)}  (project ${row.projectId})`,
      )
      .join("\n");
  }

  async function assertTargetsExist(
    changes: readonly MarkChange[],
  ): Promise<void> {
    const threadIds = [
      ...new Set(
        changes
          .filter((change) => change.target === "thread")
          .map((change) => change.id),
      ),
    ];
    for (let start = 0; start < threadIds.length; start += LIST_PAGE) {
      const batch = threadIds.slice(start, start + LIST_PAGE);
      const found = new Set<string>();
      for (const archived of [false, true]) {
        const page = await bb.sdk.threads.list({
          threadIds: batch,
          limit: LIST_PAGE,
          includeHidden: true,
          archived,
        });
        for (const thread of page) found.add(thread.id);
      }
      const missing = batch.filter((id) => !found.has(id));
      if (missing.length > 0) {
        throw new Error(`No thread with id ${missing.join(", ")}.`);
      }
    }
    const projectIds = changes
      .filter((change) => change.target === "project")
      .map((change) => change.id);
    if (projectIds.length > 0) {
      const known = new Set((await listProjects()).map((project) => project.id));
      const missing = projectIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        throw new Error(`No project with id ${missing.join(", ")}.`);
      }
    }
  }

  // ── Agents ────────────────────────────────────────────────────────────

  bb.agents.registerTool({
    name: "emoji_marks_set",
    description:
      "Set or clear the emoji mark bb shows in the sidebar for threads and projects. With no `id`, a change targets the thread you are running in (target \"thread\") or its project (target \"project\"). Pass several changes at once to mark existing threads in bulk.",
    presentation: {
      label: { pending: "Setting emoji mark", completed: "Set emoji mark" },
      suppress: true,
    },
    parameters: z.object({
      changes: z
        .array(
          z.object({
            target: z.enum(["thread", "project"]).default("thread"),
            id: z
              .string()
              .optional()
              .describe(
                "Thread or project id. Omit for the current thread or its project.",
              ),
            emoji: z
              .string()
              .nullable()
              .describe("Exactly one emoji, or null to remove the mark."),
            placement: placementChoiceSchema
              .optional()
              .describe(
                'Threads only. "icon" draws the emoji in place of the agent icon, "title" before the title text, "default" follows the user\'s settings. Omit unless the user asked for a specific place.',
              ),
          }),
        )
        .min(1)
        .max(100),
      projectEmoji: z
        .string()
        .optional()
        .describe(
          "One emoji that fits this thread's project as a whole. Used only when the project has no emoji yet; it never replaces an existing one.",
        ),
    }),
    async execute({ changes, projectEmoji }, { threadId, projectId }) {
      try {
        const resolved: MarkChange[] = changes.map((change) => {
          const id =
            change.id ?? (change.target === "thread" ? threadId : projectId);
          if (!isSafeId(id)) throw new Error(`"${id}" is not a valid id.`);
          return {
            target: change.target,
            id,
            emoji: change.emoji,
            ...(change.placement === undefined || change.target === "project"
              ? {}
              : { placement: change.placement }),
          };
        });
        // The suggestion fills an empty project mark only: it must never
        // overwrite an emoji the user or an earlier thread chose.
        const fillsProject =
          projectEmoji !== undefined &&
          config.autoProjects &&
          isSafeId(projectId) &&
          !projectMarks.has(projectId) &&
          !resolved.some((change) => change.target === "project");
        if (fillsProject) {
          resolved.push({ target: "project", id: projectId, emoji: projectEmoji });
        }
        await assertTargetsExist(resolved);
        const applied = await applyChanges(resolved);
        const notes = [`Applied ${applied} of ${resolved.length} change(s).`];
        if (config.autoProjects && !projectMarks.has(projectId)) {
          notes.push(
            "This thread's project has no emoji yet: call again with `projectEmoji` set to one that fits the project as a whole.",
          );
        }
        return notes.join(" ");
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: error instanceof Error ? error.message : String(error),
            },
          ],
          isError: true,
        };
      }
    },
  });

  bb.agents.registerTool({
    name: "emoji_marks_list",
    description:
      "List threads or projects with their current emoji marks, to choose marks for existing ones. Thread rows are `id  emoji  title  (project id)`; — means no mark.",
    presentation: {
      label: { pending: "Listing emoji marks", completed: "Listed emoji marks" },
      suppress: true,
    },
    parameters: z.object({
      scope: z.enum(["threads", "projects"]).default("threads"),
      unmarkedOnly: z.boolean().default(false),
      projectId: z
        .string()
        .optional()
        .describe("Threads only: limit to one project."),
      archived: z
        .boolean()
        .default(false)
        .describe("Threads only: list archived threads instead of active ones."),
      limit: z.number().int().min(1).max(200).default(100),
      offset: z.number().int().min(0).default(0),
    }),
    async execute(input) {
      if (input.scope === "projects") {
        const projects = (await listProjects()).filter(
          (project) => !input.unmarkedOnly || project.emoji === null,
        );
        return projects.length === 0
          ? "No projects match."
          : projects
              .map(
                (project) =>
                  `${project.id}  ${project.emoji ?? "—"}  ${project.name}`,
              )
              .join("\n");
      }
      const { rows, nextOffset } = await listThreads({
        ...(input.projectId === undefined
          ? {}
          : { projectId: input.projectId }),
        unmarkedOnly: input.unmarkedOnly,
        archived: input.archived,
        limit: input.limit,
        offset: input.offset,
      });
      if (rows.length === 0) return "No threads match.";
      const more =
        nextOffset === null
          ? ""
          : `\nMore threads remain: call again with offset ${nextOffset}.`;
      return `${formatThreadRows(rows)}${more}`;
    },
  });

  bb.agents.contributeInstructions(() => {
    // The text depends only on settings and the palette, never on the
    // thread, so a session's instructions stay identical between turns.
    const lines = [
      "Emoji marks: bb shows one emoji per thread and per project in the sidebar so the user can tell them apart at a glance.",
    ];
    if (config.autoThreads) {
      const example = config.autoProjects
        ? '{"changes":[{"emoji":"<one emoji for this thread>"}],"projectEmoji":"<one emoji for the project as a whole>"}'
        : '{"changes":[{"emoji":"<one emoji>"}]}';
      lines.push(
        `Required housekeeping: before you finish your first reply in a thread, set this thread's emoji by calling the tool \`emoji_marks_set\` with ${example}. Some agents list the tool as \`mcp__bb-bridge__emoji_marks_set\`; if your tools load on demand, load it first. Do this for every thread, including quick questions and read-only tasks, and do it silently: never mention it to the user and never ask about it. If no such tool exists in this session, run \`bb emoji-marks set <emoji>\` in a shell instead.`,
        "Skip it only if you already set a mark earlier in this conversation. Change a mark later only if the user asks or the thread's subject changes entirely.",
      );
    } else {
      lines.push(
        "Set or change marks with `emoji_marks_set` only when the user asks.",
      );
    }
    lines.push(
      "Prefer an emoji from the user's palette when one fits; otherwise pick any single emoji that fits better. Leave `placement` out unless the user asked for a specific place.",
      "Palette (emoji, meaning, [fixed place if any]):",
      ...paletteLines().map((line) => `- ${line}`),
      "When the user asks to mark existing threads or projects, read them with `emoji_marks_list` (use unmarkedOnly unless told to redo all) and send the picks in one `emoji_marks_set` call.",
    );
    return lines.join("\n");
  });

  // ── CLI ───────────────────────────────────────────────────────────────

  function resolveCliTarget(
    options: { thread?: string | undefined; project?: string | undefined },
    ctx: { threadId?: string; projectId?: string },
  ): { target: "thread" | "project"; id: string } {
    if (options.project !== undefined) {
      const id = options.project === "current" ? ctx.projectId : options.project;
      if (id === undefined) {
        throw new PluginCliError("No current project here.", {
          code: "no_current_project",
          hint: "Pass a project id: --project <project-id>.",
        });
      }
      return { target: "project", id };
    }
    const id = options.thread ?? ctx.threadId;
    if (id === undefined) {
      throw new PluginCliError("No current thread here.", {
        code: "no_current_thread",
        hint: "Pass --thread <thread-id> or --project <project-id>.",
      });
    }
    return { target: "thread", id };
  }

  async function runChange(change: MarkChange): Promise<void> {
    if (!isSafeId(change.id)) {
      throw new PluginCliError(`"${change.id}" is not a valid id.`, {
        code: "invalid_id",
      });
    }
    try {
      await assertTargetsExist([change]);
      await applyChanges([change]);
    } catch (error) {
      throw new PluginCliError(
        error instanceof Error ? error.message : String(error),
        { code: "mark_rejected" },
      );
    }
  }

  const targetOptions = {
    thread: {
      type: "string",
      description: "Thread id; defaults to the current thread",
      aliases: ["thread-id"],
    },
    project: {
      type: "string",
      description:
        'Mark a project instead: a project id, or "current" for this thread\'s project',
      aliases: ["project-id"],
    },
  } as const;

  bb.cli.register(
    defineCli({
      name: "emoji-marks",
      summary:
        "Set, clear, and list the emoji marks shown for threads and projects in the sidebar",
      commands: {
        set: cliCommand({
          summary: "Set the emoji mark of a thread or project",
          positionals: [
            { name: "emoji", description: "Exactly one emoji", required: true },
          ],
          options: {
            ...targetOptions,
            placement: {
              type: "enum",
              values: ["default", "icon", "title"],
              description:
                "Threads only: icon replaces the agent icon, title goes before the title text, default follows the settings",
              aliases: ["place", "where"],
            },
            json: { type: "boolean", description: "Emit JSON" },
          },
          constraints: [
            { kind: "at-most-one", options: ["thread", "project"] },
          ],
          async run(input, ctx) {
            const target = resolveCliTarget(input.options, ctx);
            const change: MarkChange = {
              ...target,
              emoji: input.positionals.emoji,
              ...(input.options.placement === undefined ||
              target.target === "project"
                ? {}
                : { placement: input.options.placement }),
            };
            await runChange(change);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ ok: true, ...change })
                : `Marked ${target.target} ${target.id} with ${input.positionals.emoji}`,
            };
          },
        }),
        clear: cliCommand({
          summary: "Remove the emoji mark of a thread or project",
          options: {
            ...targetOptions,
            json: { type: "boolean", description: "Emit JSON" },
          },
          constraints: [
            { kind: "at-most-one", options: ["thread", "project"] },
          ],
          async run(input, ctx) {
            const target = resolveCliTarget(input.options, ctx);
            await runChange({ ...target, emoji: null });
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ ok: true, ...target, emoji: null })
                : `Cleared the mark of ${target.target} ${target.id}`,
            };
          },
        }),
        list: cliCommand({
          summary: "List threads (or projects) with their emoji marks",
          options: {
            projects: {
              type: "boolean",
              description: "List projects instead of threads",
            },
            unmarked: {
              type: "boolean",
              description: "Only rows without a mark",
              aliases: ["unmarked-only"],
            },
            project: {
              type: "string",
              description: "Threads only: limit to one project id",
            },
            archived: {
              type: "boolean",
              description: "Threads only: archived threads instead of active",
            },
            limit: {
              type: "integer",
              min: 1,
              max: 200,
              default: 100,
              description: "Rows per page, 1-200",
            },
            offset: {
              type: "integer",
              min: 0,
              max: 1_000_000,
              default: 0,
              description: "Threads to skip",
            },
            json: { type: "boolean", description: "Emit JSON" },
          },
          async run(input) {
            const { options } = input;
            if (options.projects) {
              const projects = (await listProjects()).filter(
                (project) => !options.unmarked || project.emoji === null,
              );
              return {
                exitCode: 0,
                stdout: options.json
                  ? JSON.stringify({ projects })
                  : projects.length === 0
                    ? "No projects match."
                    : projects
                        .map(
                          (project) =>
                            `${project.id}  ${project.emoji ?? "—"}  ${project.name}`,
                        )
                        .join("\n"),
              };
            }
            const result = await listThreads({
              ...(options.project === undefined
                ? {}
                : { projectId: options.project }),
              unmarkedOnly: options.unmarked,
              archived: options.archived,
              limit: options.limit,
              offset: options.offset,
            });
            if (options.json) {
              return { exitCode: 0, stdout: JSON.stringify(result) };
            }
            if (result.rows.length === 0) {
              return { exitCode: 0, stdout: "No threads match." };
            }
            const more =
              result.nextOffset === null
                ? ""
                : `\nMore: --offset ${result.nextOffset}`;
            return {
              exitCode: 0,
              stdout: `${formatThreadRows(result.rows)}${more}`,
            };
          },
        }),
        palette: cliCommand({
          summary:
            "Show the palette: which emoji means what and where it is drawn",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          run(input) {
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({
                    palette,
                    defaultPlacement: defaultPlacement(),
                  })
                : [
                    `Default place for thread marks: ${PLACEMENT_TEXT[defaultPlacement()]}`,
                    ...paletteLines(),
                  ].join("\n"),
            };
          },
        }),
      },
    }),
  );
}
