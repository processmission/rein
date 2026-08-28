# REPL interaction reference study

Date: 2026-08-28

Reference snapshot: [`1b87677de6ff787ac0ce19a88dc1ca8a860a25d3`](https://github.com/vercel-labs/fx/commit/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3)

## Question

Which interaction properties make the reference terminal agent feel fluent,
and which of those should rein adopt without adding a full-screen TUI or a
compatibility contract?

## Evidence

The reference treats the terminal as a composer rather than a sequence of
one-shot prompts:

- Its public quick start documents streaming responses, live tool-call display,
  `/` command search, `@` file lookup, `$` skill lookup, multiline input,
  history navigation, transcript review, and interruption. See the
  [interactive quick start](https://fx.sh/docs) and
  [slash-command guide](https://fx.sh/docs/using-fx/slash-commands).
- A backslash immediately before the cursor is replaced by a newline in the
  input state; this is an editor operation, not shell parsing
  ([source](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/src/core/input/composer_line_continuation.zig#L11-L50)).
- Accepted prompts and slash commands survive restart. The end-to-end contract
  verifies reverse recall with both Up and Ctrl+P
  ([test](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/tests/e2e/prompt-history.test.ts#L89-L151)).
  The store uses private permissions, workspace keys, append records, duplicate
  suppression, and bounded compaction
  ([store](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/src/core/session/prompt_history_store.zig#L12-L163)).
- `/help` is a searchable catalog rather than an unbounded dump. Its presentation
  limits the visible window to twenty entries and keeps selection/window state
  separate from rendering
  ([presentation](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/src/ui/footer/help_menu_presentation.zig#L13-L102)).
  End-to-end tests cover category switching and text filtering
  ([test](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/tests/e2e/tui-slash-menu.test.ts#L1487-L1535)).
- The terminal title is sanitized, byte-bounded, updated from session state, and
  cleared on exit
  ([source and tests](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/src/ui/render.zig#L689-L793)).
- While a model is working, Enter queues a follow-up and Ctrl+Enter steers at a
  model boundary
  ([README](https://github.com/vercel-labs/fx/blob/1b87677de6ff787ac0ce19a88dc1ca8a860a25d3/README.md#L62-L71)).

## Rein baseline

rein already has the deeper runtime capabilities needed for most of this:

- `dsh-commands` supplies live slash-command completion.
- The dsh-derived channel supplies `submit`, `followup`, `steer`, `pending`,
  `cancel`, and `whenIdle`.
- Session events drive streaming assistant and tool presentation.
- One serialized terminal seam owns REPL input, approvals, and user questions.

The interaction gaps are above that seam: history is process-local, there is no
logical multiline input, `/help` expands every discovered skill, and no terminal
title or Escape cancellation is exposed. The REPL currently awaits `whenIdle()`
before reading the next line, so its existing channel queue/steer depth is not
yet reachable from the composer.

## Alignment decision

Adopt now:

1. `❯ ` primary and `… ` continuation prompts, with backslash-Enter logical
   multiline submission.
2. Private append-only `~/.rein/history.jsonl`, recalled per workspace and
   loaded into readline.
3. `/` and `/help [query]` as a maximum-twenty-row searchable command catalog.
   Skills remain discoverable through Tab and `/skills` but do not flood Help.
   A unique Tab match inserts directly; multiple matches use aligned command,
   description, and tag rows constrained by terminal width, with an overflow
   hint instead of an unbounded dump.
4. A sanitized, bounded TTY title that follows session/model changes and clears
   on exit.
5. Escape and Ctrl+C cancellation through the existing channel operation.

Defer:

- Full-screen menus, cursor-aware multiline editing, Shift/Alt-Enter bindings,
  file/skill overlays, and transcript scenes. They conflict with the confirmed
  line-oriented REPL scope.
- Busy-turn follow-up and steering input. Doing this correctly requires an input
  arbiter that can preempt the composer for dsh approval and user-question
  prompts; simply running two readline questions would race or deadlock the
  single input seam.

This is capability alignment only. rein keeps its own names, output, command
catalog, configuration, and implementation.
