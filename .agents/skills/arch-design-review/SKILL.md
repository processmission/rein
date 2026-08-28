---
name: arch-design-review
description: Review architecture design and structural changes against the rein design document, using the deep-module vocabulary of module, interface, depth, seam, and adapter. Use when reviewing rein architecture, module interfaces, ADRs, preset or cordis compositions, or structural code changes, or when the user asks to check or verify architecture design.
---

# Arch Design Review

## Quick start

1. Read [DESIGN.md](../../../DESIGN.md) at the repo root, then the change under review.
2. Run the four passes below; every finding must cite a file or line as evidence.
3. Report findings with severity. Do not change code unless the user asks for a fix.

## Pass 1 — design contract

Check the change against the locked decisions in DESIGN.md, especially §4, §5, and §8. A violation is a blocking finding unless the design doc was updated in the same change.

## Pass 2 — deep-module check

Use these terms exactly: module, interface, implementation, depth, seam, adapter, leverage, locality.

- Small interface, deep implementation: does the change hide behavior behind a small interface, or spread complexity across callers?
- Deletion test: if this module were deleted, would its complexity reappear at N call sites?
- Interface is the test surface: can the behavior be verified through the interface without reaching into the implementation?
- One adapter means a hypothetical seam; two adapters mean a real one. A new seam needs actual variation, such as the pipe bash backend and a future PTY backend at the terminal seam.
- Accept dependencies, don't create them; return results, don't produce side effects.

## Pass 3 — rein hard constraints

- Pure JavaScript runtime: no native addons (node-pty, koffi at runtime, landlock); win32-only deps stay stubbed.
- No dsh profile machinery, no `$DSH_HOME` or `~/.dsh`; home is `~/.rein`, project state is `.rein`.
- Node ≥ 24; Linux ARM64 and RISC-V64 only; platform-specific code stays behind allowed adapter seams.
- Configuration YAML follows original dsh conventions; `llm-deepseek:` inherits shipped defaults when omitted.
- Only the `minimal` preset ships; new presets are copies, never edits of the shipped composition.
- Permissions go through `dsh-user-approval`; the terminal answerer and high-risk classifier stay small and static.
- Session logs are append-only JSONL under `.rein/sessions`; compaction appends frames and never rewrites history.

## Pass 4 — docs and decisions

- DESIGN.md decision log (D-numbers) matches what the code does.
- AGENTS.md conventions are followed: small changes, 4-space indent, Signed-off-by.
- New seams and decisions are recorded as a decision-log entry, not left implicit.

## Report format

For each finding: `[BLOCKER | WARN | NIT] <location> — <what> — <why> — <evidence>`.

End with a one-paragraph verdict: does the change deepen or shallowen the module, and which seam decisions should be re-examined.
