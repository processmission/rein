# AGENTS.md

rein is a minimal terminal coding Agent running on DeepSeek Harness (dsh).
[DESIGN.md](DESIGN.md) is the single source of truth for architecture;
this document covers development conventions only.

## Read first

- [DESIGN.md](DESIGN.md): all confirmed design decisions (decision log D001+).
- [.agents/skills/arch-design-review/SKILL.md](.agents/skills/arch-design-review/SKILL.md): run this before and after any structural change.

## Environment

- Node >= 24 (session compaction depends on the built-in `node:zlib` zstd support).
- Use pnpm as the package manager; the release target is `@processmission/rein`.
- Target platforms are Linux ARM64 and macOS ARM64; RISC-V64 remains a core-runtime target when the selected dsh providers support it.

## Hard constraints (violations are defects)

1. Dsh-first runtime: use the official dsh shell, subprocess, terminal, and
   PTY seams; do not add rein-owned native process/PTY implementations or
   compatibility shims. Native dependencies, when required by a selected dsh
   provider, must remain explicit deployment dependencies.
2. Do not introduce the dsh profile mechanism or use the default `~/.dsh`.
   When an official dsh provider requires `DSH_HOME`, set it explicitly to the
   active `~/.rein` runtime root; all rein-owned data still uses `~/.rein` and
   `.rein`.
3. Align configuration YAML with the original dsh conventions; inherit factory
   defaults when omitted instead of copying them.
4. The only built-in preset is `minimal`; derive user presets by copying them
   and never modify built-in files.
5. Route all permissions through the `dsh-user-approval` seam; do not create a
   separate approval mechanism.
6. Session logs are append-only JSONL.

## Code conventions

- Keep changes small; use one tab or four spaces for indentation, with four
  spaces as the default.
- Record new decisions in the DESIGN.md decision log before writing code.
- Describe structure with the deep-module vocabulary: module / interface /
  implementation / depth / seam / adapter. Avoid component / service /
  boundary.
