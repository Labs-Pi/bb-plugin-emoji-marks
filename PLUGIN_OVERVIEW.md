Tell threads and projects apart at a glance. Each one gets a single emoji in the sidebar, chosen by the agent working in it or by you.

## What you get

- A thread's emoji in place of its agent icon, or before its title.
- A project's emoji before the project's name.
- A palette you edit: which emoji stands for what, and where it shows.
- A searchable emoji picker in the plugin's settings, in English and Russian.
- **Emoji** and **Emoji place** actions in every thread menu.

## How it works

On its first turn in a new thread, the agent picks an emoji from your palette that fits the task. It also gives the project an emoji if it has none. Automatic marking never replaces a mark that already exists. Ask an agent to mark your existing threads and it goes through the unmarked ones in bulk. Both automatic behaviors can be turned off in the settings.

Agents use two tools, `emoji_marks_set` and `emoji_marks_list`. The same operations are available in a shell as `bb emoji-marks set`, `clear`, `list`, and `palette`.

Where a thread's emoji shows is decided by the thread's own setting first, then the palette entry for that emoji, then the plugin default.

## Requirements

- bb's built-in thread list. A plugin that replaces the thread list will not show the marks.
- No account, external service, or network access. Marks are stored in bb's own database on your machine.

## Limits

Marks are drawn over the sidebar rows and never change a thread's real title, so the thread header and the mobile app do not show them. Archived threads are not marked.

Automatic marking relies on the agent following an instruction. Larger models do it reliably; small models at low reasoning effort may skip it, and you can mark those threads from the thread menu.
