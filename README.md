# Emoji Marks

A [bb](https://getbb.app) plugin that marks threads and projects in the sidebar
with an emoji, so you can tell them apart at a glance.

![Threads and projects marked with emoji in the bb sidebar](screenshots/sidebar.png)

## What it does

- **Thread emoji.** Each thread can carry one emoji. It shows either in place
  of the agent icon or before the title, whichever you prefer.
- **Project emoji.** Each project can carry one emoji, shown before its name.
- **Agents pick the emoji.** On its first turn in a new thread the agent
  chooses an emoji that fits the task, and gives the project one if it has
  none. Ask an agent to "mark my existing threads" and it goes through the
  unmarked ones in bulk.
- **Your palette.** You decide which emoji stands for what and where it
  shows. Agents are told to choose a thread's emoji from that list; a
  project's emoji is their free choice.
- **By hand.** Every thread menu has an **Emoji** action, a marked thread
  also has **Emoji place**, and there is a `bb emoji-marks` command.

## Install

```sh
bb plugin install https://github.com/Labs-Pi/bb-plugin-emoji-marks
```

Or from a local clone:

```sh
git clone https://github.com/Labs-Pi/bb-plugin-emoji-marks
cd bb-plugin-emoji-marks
npm install
bb plugin install .
```

Requires bb 0.52 or newer and bb's built-in thread list.

## Settings

Open **Settings → Plugins → Emoji Marks**.

![Palette editor with the emoji picker open](screenshots/settings.png)

| Setting | What it does |
| --- | --- |
| Default place for a thread's emoji | In place of the agent icon, or before the title. |
| Agents pick an emoji for new threads | Turn off to mark threads only by hand or on request. |
| Agents pick an emoji for a project that has none | Turn off to set project emoji only by hand. |
| Palette | One row per emoji: what it stands for and where it shows. **Default** follows the first setting. |
| Project emoji | One emoji per project. |

Clicking an emoji opens a picker with search in English and Russian. You can
also paste any emoji into the search field. Emoji that your system font
cannot draw are left out of the picker.

### Where a thread's emoji shows

The first rule that applies wins:

1. The place set on the thread itself (**Emoji place** in the thread menu).
2. The place set for that emoji in the palette.
3. The default from the settings.

## Using it

### Thread menu

![Emoji action in the thread menu](screenshots/thread-menu.png)

Right-click a thread, or open its menu, and choose **Emoji** to pick from the
palette or remove the mark. Once a thread has a mark, **Emoji place** moves
the emoji between the agent icon and the title for that thread.

### Agents

Agents get two tools:

- `emoji_marks_set` sets or clears the emoji of threads and projects, up to
  100 changes per call. It keeps a mark that already exists unless `replace`
  is true, so automatic marking never overrides an emoji you picked. Its
  optional `projectEmoji` gives the thread's project an emoji when the
  project has none.
- `emoji_marks_list` lists threads or projects with their marks, optionally
  only the unmarked ones.

### Command line

```sh
bb emoji-marks set 🐛                          # the current thread
bb emoji-marks set 🚀 --thread <thread-id> --placement title
bb emoji-marks set ✨ --if-unmarked            # keep an existing mark
bb emoji-marks set 🛒 --project <project-id>
bb emoji-marks clear --thread <thread-id>
bb emoji-marks list --unmarked
bb emoji-marks list --projects
bb emoji-marks palette
```

Add `--json` to any command for machine-readable output.

## How it works

- **Storage.** Marks and the palette live in the plugin's key-value storage
  inside bb's own database on your machine. The plugin makes no network
  requests.
- **Drawing.** bb has no extension point for a thread row's agent icon or a
  project's header, so the plugin draws marks with a stylesheet keyed on the
  thread and project ids in the sidebar's markup. A thread's real title is
  never changed.
- **Agents.** The plugin adds a short instruction block with the palette to
  each thread. The text depends only on the settings and the palette, so it
  stays identical between turns of a thread. Palette notes are passed to
  agents as quoted single-line text.

## Limitations

- Automatic marking relies on the agent following an instruction. In testing,
  Opus and Sonnet marked their threads; Haiku at low reasoning effort often
  skipped it. Mark those threads from the thread menu, or ask an agent to mark
  the unmarked ones.
- Marks show in the desktop and web sidebar only. The thread header and the
  mobile app do not show them.
- The stylesheet targets the markup of bb's built-in thread list. A plugin
  that replaces the thread list will not show marks, and a change to that
  markup in a future bb release may require an update here.
- Archived threads are not marked in the sidebar.
- A thread that was already running when the plugin was installed gets the
  agent instructions the next time its session starts.

## Development

```sh
npm install
bb plugin install .   # register this folder
bb plugin dev         # rebuild and reload on every save
npm run typecheck
```

| Path | Contents |
| --- | --- |
| `server.ts` | Storage, RPC, agent tools and instructions, the `bb emoji-marks` command. |
| `app.tsx` | The stylesheet overlay, thread menu actions, settings sections. |
| `lib/marks.ts` | Shared logic: emoji validation, placement rules, stylesheet builder. |
| `components/emoji-picker.tsx` | The emoji picker. |
| `lib/emoji-data.ts` | Generated emoji table; rebuild with `npm run generate:emoji`. |
| `components/ui`, `lib/utils.ts`, `lib/portal-scope.ts`, `lib/ime-keyboard.ts` | Components vendored from bb's plugin registry. |
| `skills/emoji-marks` | The skill that tells agents how to use the tools. |

## Credits

Emoji names and keywords come from
[emojibase](https://github.com/milesj/emojibase) (MIT), which builds on
Unicode data (Unicode License). UI components are vendored from the
[bb](https://github.com/get-bb/bb) plugin registry (MIT) and derive in part
from [shadcn/ui](https://github.com/shadcn-ui/ui) (MIT). The licence texts are
in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE). Third-party material keeps its own licences, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
