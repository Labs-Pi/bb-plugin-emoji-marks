---
name: emoji-marks
description: Set, change, clear, or list the emoji marks bb shows for threads and projects in the sidebar. Use when the user asks to give a thread or project an emoji, to mark existing threads, to move an emoji between the agent icon and the title, or asks what the palette is.
---

# Emoji marks

The Emoji Marks plugin keeps one emoji per thread and one per project and draws
them in bb's sidebar. A thread's emoji shows either in place of the agent icon
(`icon`) or before the title text (`title`). A project's emoji shows before its
name. Marks are drawn by the app; they never change a thread's real title.

## Tools

- `emoji_marks_set` takes `changes`, each `{ target, id?, emoji, placement? }`.
  `target` is `thread` (default) or `project`. Without `id` the change applies
  to the current thread or its project. `emoji` is exactly one emoji, or `null`
  to remove the mark. One call accepts up to 100 changes. A mark that already
  exists is kept and reported back unless the top-level `replace` is true.
  The optional top-level `projectEmoji` gives the current thread's project an
  emoji only when the project has none.
- `emoji_marks_list` lists threads or projects with their marks. Set
  `unmarkedOnly` to see only those without one. Thread pages hold up to 200
  rows; follow the `offset` it prints.

The same operations exist as `bb emoji-marks set|clear|list|palette` for
shells; run `bb emoji-marks --help` for the options.

## Choosing

- Choose a thread's emoji from the user's palette (`bb emoji-marks palette`,
  also in your instructions). Use one outside it only when the user names it.
- Leave `placement` out. The palette entry and the user's default setting
  decide the place. Pass `icon` or `title` only when the user names a place.
- A project's emoji should describe the project as a whole, not the current
  task.

## Marking existing threads

1. Call `emoji_marks_list` with `unmarkedOnly: true` (add `archived: true` only
   if the user asks for archived threads).
2. Choose an emoji for each thread from its title.
3. Send every pick in one `emoji_marks_set` call, then continue with the next
   page if the list said more remain.
4. Report how many threads you marked. Do not list every thread.

Marks that already exist are kept by default. Pass `replace: true` only when
the user asks to redo them.
