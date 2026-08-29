# rein Design Document

Status: confirmed (architecture revision 2026-08-27). This document is the
source of truth for the rein architecture. A structural change must update the
decision log here before code is changed.

## 1. Purpose

rein is a small terminal coding Agent built on DeepSeek Harness (dsh). It is a
端侧 runtime distribution and composition of dsh, not a second implementation
of the dsh agent loop, shell, terminal, session, or plugin system.

The product value is the composition: a user selects an Agent preset, and the
preset gives the model a coherent persona, tool set, context policy, and
compaction policy for a particular kind of work. rein supplies the lightweight
CLI, local layout, preset selection, and terminal experience needed to run
that composition on an endpoint.

The first release targets a fluent Linux ARM64 endpoint experience. macOS
ARM64 is also a supported development and deployment target. RISC-V64 keeps
the core runtime target; capabilities that require an unavailable platform
provider are not emulated by rein.

## 2. Goals and non-goals

Goals:

- Use dsh's stable public modules and Cordis/plugin composition as the runtime
  foundation.
- Provide the common endpoint conversation loop: interactive REPL, one-shot
  prompt, streaming response, model and preset selection, session resume,
  approval, and diagnostics.
- Preserve the dsh-TUI domain capability surface: its command catalog, session
  lifecycle, workspace/provider operations, settings, skills, subagents,
  plugin extensions, and trajectory/diagnostic operations.
- Make Agent presets the primary unit for improving model performance through
  deliberate prompt, tool, context, and compaction composition.
- Preserve dsh's plugin mechanism so a user can add a dsh plugin through a
  declared preset/composition or an alternate composition file.
- Use dsh's shell seam for ordinary command execution and dsh's terminal seam
  for persistent PTY sessions. rein does not implement either protocol.
- Keep the terminal experience line-oriented and usable without a full-screen
  TUI.
- Keep platform-specific process and PTY behavior behind dsh providers or a
  small rein adapter that only supplies endpoint facts.

Non-goals:

- Reimplementing the dsh agent loop, shell executor, terminal session,
  subprocess runtime, approval mechanism, or session persistence.
- Maintaining compatibility with another CLI's command names, output format,
  source tree, or implementation details. rein owns its own capability list.
- Providing a full-screen terminal UI.
- Emulating a missing PTY, subprocess, sandbox, or platform provider with a
  second rein implementation.
- Reproducing the dsh-TUI full-screen renderer, mouse model, alternate screen,
  or visual layout. Those are replaced by line-oriented REPL presentation.
- Retaining dsh-TUI profile migration or compatibility paths; rein uses its
  own `.rein` layout and one pinned dsh release.

## 3. Architecture

The architecture has five planes:

- dsh runtime plane: official Cordis, agent, session, model, settings,
  credentials, persistence, compaction, tools, approval, and subprocess
  modules.
- preset plane: the immutable built-in `minimal` preset and copy-derived user
  presets. A preset composes the model-facing persona, tools, terminal
  capabilities, and context policy.
- domain plane: the dsh-TUI-derived, UI-independent channel and adapters that
  implement session actions, command semantics, workspace/provider flows,
  settings, skills, subagents, extensions, and diagnostics.
- endpoint plane: rein-owned path resolution, `.rein` layout, CLI argument
  parsing, REPL presentation, and the small adapters needed to feed endpoint
  facts into dsh.
- platform plane: dsh's local subprocess and PTY providers. rein does not
  inspect process trees, allocate PTYs, implement shell completion protocols,
  or create a second process-control protocol.

The main runtime flow is:

```text
rein CLI / REPL
        │
        ▼
endpoint adapters ──► dsh boot + Cordis composition
                              │
                              ▼
                       Agent + selected preset
                        ┌───────────────┴───────────────┐
                        ▼                               ▼
                 dsh shell seam                  dsh terminal seam
                 ctx.shell                       ctx.terminals
                        │                               │
                        ▼                               ▼
                 one-shot commands              persistent PTY sessions
```

The interface at each seam must remain small and public. dsh owns the deep
implementation and lifecycle; rein only adapts configuration and presentation.

## 4. dsh modules to retain

Use the latest supported dsh release across the composition (currently
`0.1.1-rc.2`). Do not copy dsh source,
patch private shapes, or add compatibility branches for older releases.

### Runtime and agent

- `@deepseek-ai/cordis` and the required Cordis loader/include/group/timer
  modules.
- `dsh-app-boot`, `dsh-invariants`, `dsh-scope`, and `dsh-launch-environment`.
- `dsh-agent`, `dsh-agent-loop`, `dsh-agent-default-model`, `dsh-session`,
  `dsh-session-persistence`, and `dsh-session-projection`.
- `dsh-token-meter` and `dsh-compaction-basic`.

### Model and local data

- `dsh-llm` and the official DeepSeek model adapter.
- `dsh-credentials` and `dsh-credentials-local`.
- `dsh-settings` and `dsh-settings-file` with explicit `.rein` paths supplied
  by the endpoint composition.
- `dsh-session-persistence-jsonl` for append-only JSONL session records and
  the dsh-supported compression behavior.

### Shell and terminal

- `dsh-subprocess` is the process seam. The local provider owns process
  creation, process groups, output collection, cancellation, and cleanup.
- `dsh-shell` is the shell executor seam (`ctx.shell`).
- `dsh-bash-local` is the local Bash executor for bounded one-shot commands.
- `dsh-tool-bash` is the model-facing `bash` tool.
- `dsh-tool-bash-persistent` is the official owner-scoped persistent `bash`
  tool over `ctx.terminals`; it replaces rein's former persistent shell
  implementation.
- `dsh-terminal` owns `ctx.terminals`, terminal session identity, ownership,
  and terminal operations.
- `dsh-terminal-bash` is the persistent Bash PTY backend.
- `dsh-tool-terminal` provides `terminal_open`, `terminal_send`,
  `terminal_read`, `terminal_signal`, `terminal_close`, and `terminal_list`.
- `dsh-subprocess-local` is the local process/PTY provider when the selected
  endpoint distribution supports it. The provider is not reimplemented in
  rein.

### Files and policy

- `dsh-tools` and the official filesystem/editor tool modules.
- `dsh-agent-presets` for preset discovery, copying, and mounting.
- `dsh-commands` for the human command registry consumed by the domain module
  and rein REPL.
- `dsh-user-approval` for all approval decisions.
- `dsh-session-query` and `dsh-session-title` for session listing, lineage,
  previews, and durable title operations.
- `dsh-skill`, `dsh-skill-filesystem`, and `dsh-tool-skill` for the skill
  catalog and direct skill invocation.
- `dsh-user-questions` and `dsh-tool-ask-user` for model and provider-wizard
  questions; the REPL supplies the line-oriented answerer.
- `dsh-llm-pi-ai` as the optional official provider/configuration adapter, so
  `/provider` uses the same settings and credential seams as the model loop.
- `dsh-goal`, `dsh-goal-round-driver`, `dsh-tool-goal`, `dsh-plan-mode`, and
  `dsh-command-goal` for the retained goal and plan command surface.
- `dsh-subagent`, its in-process spawn/fork providers, and
  `dsh-tool-subagent` for the retained `/agents` and delegation capabilities.
- The official dsh modules required by dsh-TUI's retained command operations:
  user questions, plan/goal commands, skills, subagents, session queries, and
  workspace/storage providers where those capabilities are composed.
- dsh-TUI's non-visual extension seams: workspace commands, command trees,
  settings sections, plugin diagnostics, message observers, render metadata,
  and scene descriptors. REPL renders their results as text.
- dsh's sandbox/policy modules when the selected endpoint deployment provides
  them. rein must not add a parallel permission or sandbox mechanism.

## 5. Endpoint runtime and platform policy

- Linux ARM64 is the primary endpoint target and must support the complete
  first-release conversation loop.
- macOS ARM64 is a supported endpoint target and uses the official dsh local
  providers for shell and PTY behavior.
- RISC-V64 supports the pure dsh core and every capability whose official
  provider is available. A missing PTY provider is an unavailable capability,
  not a reason to add a rein fallback implementation.
- Node.js 24 or newer is required.
- rein-owned code has no native process or PTY implementation. If the dsh
  local PTY provider has a platform-native dependency, that dependency belongs
  to the selected dsh deployment profile and must be declared explicitly. It
  is not hidden, vendored, or replaced by rein code.
- All dsh packages are pinned to one supported release. A release upgrade is
  a deliberate composition change, not a runtime compatibility problem to
  solve inside rein.
- The global rein root is `~/.rein`. Boot sets the official `DSH_HOME` input to
  this directory, so dsh keeps its original single-root names and behavior:
  `settings.yaml`, `.credentials.yaml`, `.env`, `skills/`, `.agent-presets/`,
  and dsh-owned storage all live under the renamed root. rein adds only its
  direct `cordis.yml`, preferences, and fallback session/trace artifacts there.
- The nearest project `.rein` owns project `skills/`, `sessions/`, and
  `traces/`. This is the project spelling of dsh's `.dsh` convention; rein does
  not create project settings, credentials, composition, or preset layers.
- Explicit `--config` wins over `~/.rein/cordis.yml`. Credentials remain
  global-only so a project directory never becomes a default secret store.
- rein never uses the dsh profile mechanism or the default `~/.dsh`; this is a
  root-path relocation, not a second configuration system.

## 6. Agent presets

The Agent preset is the product's main model-performance module.

- Only `minimal` is built into the first release.
- The built-in preset is immutable and is never edited at runtime.
- A user preset is created by copying a built-in preset, then changing its dsh
  composition and model-facing instructions.
- Preset composition owns persona, tool roster, tool descriptions, terminal
  capability selection, context guidance, and compaction policy.
- Model and credential values remain endpoint settings; `--model` and
  `--preset` are run-scoped overrides unless a session rule explicitly records
  a change.
- A preset must be mountable through the public dsh AgentPresets interface.
  rein must not depend on private dsh context fields.

Custom dsh plugins are declared through the dsh Cordis composition used by a
preset or an explicitly selected composition file. rein supplies explicit
system and user preset roots and trust configuration where dsh requires them;
it does not invent a second plugin format. A plugin that cannot be resolved or
mounted fails loudly. There is no fallback to a built-in implementation.

Preset discovery uses the immutable built-in root plus dsh's original user root
under `$DSH_HOME/.agent-presets`. With `DSH_HOME=~/.rein`, copy/delete therefore
operate on `~/.rein/.agent-presets` without a rein-owned preset-path adapter.

## 7. Shell and terminal capabilities

### Ordinary shell

The model-facing `bash` tool uses the official dsh Bash capability. For
bounded commands the host composition provides `ctx.shell` through
`dsh-bash-local`/`dsh-bash-sandbox` and `dsh-tool-bash`; the minimal Agent
preset may shadow it with `dsh-tool-bash-persistent`, which uses the official
`ctx.terminals` PTY stack. In both cases dsh owns command defaulting,
timeout/cancel classification, output limits, process groups, background
handles, and cleanup. rein owns only the user-facing composition and
presentation.

The first release uses the official dsh persistent Bash tool for the common
coding loop. A direct one-shot dsh shell tool remains available to presets that
prefer bounded execution. Persistent shell state belongs to dsh's terminal
capability, not to a rein-specific shell protocol.

### REPL and dsh-bash

The REPL does not execute human input through `ctx.shell` directly. `dsh-bash`
is a model-facing tool: the line-oriented REPL hands ordinary text to
`Agent.followup()`, and the selected Agent preset decides whether the model
uses bounded dsh `bash` or the persistent dsh `bash` tool. Slash commands go
through `dsh-commands` and never become model prompts. This keeps one execution
path for tool calls, approval, session events, and persistence.

If a future endpoint needs direct human PTY interaction, it should consume the
official `dsh-tool-terminal` interface; it should not make the REPL a second
shell executor or duplicate dsh-bash's tool contract.

### Persistent terminal

The optional `terminal_*` tools use `ctx.terminals` and the official dsh Bash
PTY backend. The persistent `bash` tool also consumes this seam internally.
The terminal capability is line-oriented and supports persistent
cwd/environment/interactive stdin across calls. Terminal session ownership,
readiness, scrollback, signals, and awaited cleanup remain inside dsh.

PTY sessions complement the one-shot shell; they do not replace it. Full-screen
alternate-buffer programs, keystroke automation, terminal restoration after
process loss, and cross-Agent terminal sharing are deferred.

rein does not contain a custom `ShellSession`, PTY allocator, output protocol,
exit-record protocol, process-tree inspector, or high-risk shell classifier.

## 8. Permissions and endpoint safety

- All approval decisions flow through `dsh-user-approval`.
- The dsh shell and sandbox/policy seams own command authorization and process
  confinement when those modules are composed.
- PTY input is not reclassified by rein text matching. A terminal session is a
  broader capability; its opening, ownership, sandbox mode, and lifecycle must
  be governed by dsh policy.
- `--yes` is a dsh approval configuration, not a second rein approval path.
- Failure to mount the required dsh policy or provider is an explicit startup
  or tool error. rein does not silently downgrade to a weaker implementation.

## 9. Sessions and diagnostics

- Use dsh session persistence as the only session log implementation.
- Session records are append-only JSONL under the project `.rein/sessions`, or
  under `~/.rein/sessions` when no project is detected.
- Resume recomposes the recorded Agent preset through dsh AgentPresets.
- Terminal processes are live endpoint resources and are not restored from a
  session log after the process exits.
- The first diagnostics surface is a small `/trace` view/export over the dsh
  event stream. It must not become a second persistence format.

## 10. CLI and REPL scope

The REPL preserves the complete dsh-TUI command vocabulary while replacing
pickers, scenes, and dialogs with text output and line-oriented input. The
first release exposes:

- Top-level: `rein`, `rein --ask "<prompt>"`, `rein "<prompt>"`,
  `rein ask "<prompt>"`, `--model`, `--preset`, `--resume`, `--config`,
  `--yes`, `--help`, and `--version`.
- Interactive conversation commands: `/new`, `/clear`, `/compact`, `/resume`,
  `/rename`, `/recap`, `/rewind`, `/tree`, `/fork`, `/export`, `/btw`, and
  `/trace`.
- Environment and session commands: `/context`, `/status`, `/cost`, `/config`,
  `/reload`, `/settings`, `/doctor`, `/init`, and `/agents`.
- Model and presentation commands: `/activity`, `/preset`, `/theme`, `/color`,
  `/lang`, `/model`, `/effort`, `/thinking`, and `/tokens`.
- Account, policy, and extension commands: `/balance`, `/provider`, `/login`,
  `/logout`, `/permission`, `/add-dir`, `/hooks`, `/mcp`, `/skills`,
  `/plugins`, and `/update`.
- Endpoint commands and aliases: `/vim`, `/terminal-setup`, `/connect`,
  `/workspace`, `/help`, `/tips`, `/restart`, `/exit`, `/quit`, and `/q`.
- Hidden and dynamic commands: dsh-TUI hidden commands, dsh registry commands
  such as `/plan` and `/goal`, skill commands, and provider-contributed
  workspace/command-tree entries.
- Output: streamed assistant text, compact tool-call summaries, stable errors,
  and a non-interactive mode that fails closed when approval needs input.
- Shell shorthand: `!command` runs through the dsh shell seam as a local-only
  interaction; `!!command` additionally follows up with the captured output as
  model context. Both forms remain outside the rein execution implementation.

REPL command discovery, dispatch, and slash-command completion use the dsh
`dsh-commands` registry. The top-level option parser remains a small rein
endpoint adapter; shell completion for the CLI is deferred until it has a
separate design and source of truth.

For an interactive no-argument launch, the endpoint adapter binds the process
controlling terminal whenever one exists. Inherited non-TTY stdin is used only
when no controlling terminal is available. One-shot `rein ask` keeps ordinary
stdin semantics. This selection does not allocate a PTY or implement a terminal
provider.

Interactive intent and TTY capability are separate facts. A no-argument REPL
always prints prompts and permits line-oriented questions even when its usable
transport is a pipe or socket; a real TTY additionally enables readline editing
and completion. One-shot and explicitly non-interactive callers continue to
fail closed when an approval would require human input.

The endpoint input adapter owns a small, explicit REPL interaction contract:

- `❯ ` is the primary prompt and `… ` is the continuation prompt. A backslash
  immediately before Enter replaces that backslash with a newline; the complete
  logical input is submitted once.
- Accepted prompts and slash commands are appended to a private
  `~/.rein/history.jsonl` input-history file and recalled per workspace. This is
  readline state, not Agent context or session truth; dsh session persistence
  remains the sole durable conversation history.
- `/` and `/help [query]` expose a bounded, searchable command catalog sourced
  from the live `dsh-commands` projection. User skills stay available through
  completion and `/skills`, but are not expanded into the command catalog.
- Tab completion inserts an exact single match. Multiple matches render as a
  terminal-width-aware, maximum-twenty-row command/description/tag table; an
  overflow row asks for a narrower prefix without becoming a false completion.
- `Ctrl+C`, and `Escape` on a TTY while the Agent is working, call the channel's
  cancellation operation. They do not create a second abort protocol.
- A real TTY receives a sanitized, bounded terminal title derived from the live
  session and model; non-TTY output never receives terminal-control sequences.

The first line-oriented implementation remains serial across a submitted turn:
the next input prompt appears after the Agent becomes idle. Accepting follow-up
or steering input while a turn is active requires a preemptible input arbiter so
dsh approval and user-question prompts can take ownership without racing the
composer. That behavior is deferred rather than weakening the single terminal
input seam.

Commands that were visual pickers in dsh-TUI keep their direct argument forms
and gain a textual list/selection form when no argument is supplied. A
TUI-only visual setting remains visible through `/settings` only when it has a
meaningful REPL representation; otherwise the command reports its current
value or that the visual-only effect is not applicable.

Later capabilities such as teams, external workflow publishing, advanced
workspace management, and broad diagnostics require their own design decision.

## 11. Package and composition layout

```text
rein/
├── DESIGN.md
├── AGENTS.md
├── LICENSE
├── src/
│   ├── bin.ts              # entry point and lifecycle
│   ├── args.ts             # top-level argument parsing
│   ├── boot.ts             # dsh composition and endpoint facts
│   ├── driver.ts           # selected Agent and presentation wiring
│   ├── dsh-adapter/        # dsh-TUI-derived domain/channel modules
│   ├── plugins/repl.ts     # interactive REPL plugin
│   ├── paths.ts            # ~/.rein and project .rein layout
│   └── trace.ts            # event-stream diagnostics presentation
├── config/
│   ├── rein.cordis.yml     # endpoint composition template
│   └── presets/minimal/    # immutable built-in Agent preset
├── install.sh              # curl/bootstrap installer for GitHub source
└── tests/
```

The rein-owned shell, PTY, high-risk classifier, loader compatibility shim,
and vendored dsh implementations are removed. The package ships the official
dsh modules plus only the endpoint adapters that rein actually owns. The only
new interactive implementation in rein is the line-oriented REPL plugin.

## 12. Dependency policy

The dependency set is the smallest official dsh composition that provides:

- boot, Cordis, agent, session, model, settings, credentials, persistence, and
  compaction;
- filesystem/editor tools and approval;
- `dsh-subprocess` plus the selected local provider;
- `dsh-shell` plus `dsh-bash-local` and `dsh-tool-bash`;
- `dsh-terminal` plus `dsh-terminal-bash` and
  `dsh-tool-bash-persistent`; `dsh-tool-terminal` is added when direct terminal
  session operations are exposed to the model.

No dsh source is vendored or patched. No dsh private implementation shape is
rewritten by rein. If a required official module is unavailable for a target
platform or release, that target/deployment is unsupported until the dsh
composition changes explicitly.

## 13. Design risks

- dsh is a developer-preview dependency; exact release pinning and deliberate
  upgrades are preferred over compatibility code.
- Local PTY availability and native dependency support vary by platform. The
  core must remain useful without PTY on a deployment where the provider is not
  available, but it must not pretend to provide terminal capability there.
- PTY sessions are less auditable than one-shot shell calls. Their policy and
  ownership must remain in dsh, and the model-facing description must make the
  distinction clear.
- Endpoint fluency must be measured on Linux ARM64 with cold-start time,
  steady-state memory, first-token latency, tool-call latency, and installed
  package size. No performance claim is accepted without measurements.
- The REPL has a larger command surface because it preserves dsh-TUI's domain
  operations, but it must not grow a second implementation of dsh execution,
  persistence, approval, or PTY behavior.

## 14. Decision log

| ID | Decision | Rationale |
|---|---|---|
| D001 | rein is a dsh-based endpoint runtime distribution and composition, not a reimplementation of the dsh agent loop | Preserves dsh's depth and lets rein focus on endpoint ergonomics and preset composition |
| D002 | Use the latest supported dsh shell and terminal seams instead of rein-owned shell or PTY implementations | The shell and terminal lifecycle, process groups, output, and cleanup already have stable dsh seams |
| D003 | Use dsh's one-shot shell capability for bounded commands and dsh's terminal capability for persistent PTY state | These are different interfaces with different audit and interaction semantics |
| D004 | Remove rein's custom persistent shell protocol, PTY protocol, process inspector, and high-risk classifier | Avoid duplicated implementations and keep platform behavior in dsh adapters |
| D005 | Keep Cordis composition and dsh AgentPresets as the extension mechanism | Presets are the unit that combines prompt, tools, context, and compaction for model performance |
| D006 | Do not add dsh compatibility layers or private-shape rewrites | A single pinned dsh release gives locality; unsupported releases fail loudly |
| D007 | Keep only endpoint adapters in rein: `.rein` paths, CLI/REPL, preset roots, and presentation | These are product concerns that dsh does not own |
| D008 | The built-in preset is `minimal`, immutable; user presets are copy-derived | Keeps the shipped composition stable while allowing deliberate customization |
| D009 | All approvals use `dsh-user-approval`; no rein permission mechanism exists | One approval seam gives consistent policy and audit behavior |
| D010 | Use dsh session persistence and event streams as the only durable session truth | Resume, compaction, and diagnostics must observe one append-only history |
| D011 | The common endpoint conversation loop is the first release scope | It delivers useful value before broad command-surface expansion |
| D012 | The first endpoint targets Linux ARM64 and macOS ARM64; RISC-V64 keeps the core where official providers exist | Platform capabilities are explicit; missing providers are not hidden by rein fallbacks |
| D013 | PTY native dependencies, when required, come from the selected official dsh provider and are declared by the deployment | rein owns no native implementation while still using the official terminal capability |
| D014 | rein owns its own command registry and capability list; it does not mirror another CLI's names or compatibility contract | Capability alignment is a product choice, not source or command compatibility |
| D015 | The final rein-owned interactive module is a REPL plugin over `dsh-commands`, `Agent.followup`, and dsh session events | Human command dispatch and presentation belong to the endpoint plane; agent execution and durable truth remain in dsh |
| D016 | The dependency baseline is the latest coherent dsh rc (`0.1.1-rc.2` at this design revision); no older rc compatibility is maintained | A single dsh release keeps the composition local and makes upstream changes explicit |
| D017 | Set the official `DSH_HOME` input to the active explicit rein home for one runtime, while never using the default dsh home | Official dsh providers use this input for local state; mapping it to `.rein` keeps one owned data root without reintroducing dsh profiles |
| D018 | The first release uses one official dsh settings document under the rein home; project `.rein` owns session and trace artifacts only | Superseded by D024 after project configuration became a product requirement |
| D019 | A process owns at most one booted rein runtime because official dsh home resolution is process-global | Rejecting a second runtime prevents `DSH_HOME` and dsh-owned local state from being routed across homes |
| D020 | REPL slash-command completion reads the current Agent's `dsh-commands` registry; CLI option completion is deferred | One registry remains the source of truth for visible REPL commands, including preset-scoped commands, without duplicating names in the terminal adapter |
| D021 | Use dsh-TUI's UI-independent domain/channel modules and complete command vocabulary as the REPL capability baseline; replace only the TUI front door | Preserves mature session and command operations while keeping React/Ink/Yoga outside rein; visual pickers become textual interactions |
| D022 | Session reads use the current dsh `sessionQuery`/`sessionPersistence` seams and extension lifetimes use public Cordis effects; no copied log reader, profile migration, or Fiber/runner monkey-patch is retained | Keeps one owner for session format and lifecycle behavior on the pinned dsh release |
| D023 | An interactive no-argument launch binds `/dev/tty` whenever a controlling terminal exists; inherited stdin is the fallback, while `rein ask` keeps ordinary stdin semantics | Makes interactive intent deterministic across launchers that expose stdin as a character device, FIFO, socket, or preloaded control stream without creating another PTY implementation |
| D024 | `~/.rein` is the global root; optional project `cordis.yml`, `settings.yaml`, and presets are selected at file/root granularity with explicit config > project > global, while credentials remain global-only | Superseded by D025; this introduced a configuration-selection layer that dsh's single-root home already made unnecessary |
| D025 | Set `DSH_HOME=~/.rein` and retain dsh's original single-root names; project `.rein` is limited to project skills and rein session/trace artifacts | Implements the requested path rename with maximum leverage from dsh defaults and no custom settings merge, preset-root hierarchy, profile migration, or project secret store |
| D026 | Model human-interactive intent separately from TTY capability; the no-argument REPL prints prompts over any usable line transport, while TTY-only editing/completion remains conditional | Terminal hosts may proxy stdin as a socket without a controlling terminal; hiding the prompt in that valid interactive mode made a working REPL appear broken |
| D027 | Align the line-oriented REPL on an owned interaction contract: primary/continuation prompts, workspace-scoped private history, bounded command search and formatted completion, dsh-channel cancellation, and sanitized TTY titles | These endpoint ergonomics improve fluency without importing a full-screen composer, duplicating dsh runtime behavior, or claiming command/source compatibility with another CLI |
| D028 | Accept a direct positional prompt (`rein "<prompt>"`) as the one-shot alias of `rein ask "<prompt>"` | Keeps the common single-request path short while preserving the explicit form, REPL behavior, flags, and one shared driver |
| D029 | Accept `--ask "<prompt>"` as the canonical explicit one-shot option while retaining the two positional/command aliases | Makes one-shot intent unambiguous in scripts and leaves the interactive no-argument entry unchanged |
| D030 | Ship a POSIX `install.sh` that downloads a GitHub source archive, builds in staging, and registers `rein` in a user bin directory | Provides a one-command GitHub installation without publishing to a package registry or asking users to reproduce the dependency/build/link workflow; the installer remains an endpoint adapter, not a runtime implementation |

## 15. Milestones

- M0: replace the current custom composition with the latest official dsh
  shell, subprocess, and terminal module graph; delete rein-owned shell/PTY
  code and dsh compatibility/vendoring code.
- M1: finish the common endpoint conversation loop: `ask`, the rein REPL
  plugin, streaming, model/preset selection, sessions, resume, approval, and
  stable errors.
- M2: migrate the dsh-TUI-derived domain/channel module and all command groups;
  replace picker/dialog/scene interactions with textual REPL flows.
- M3: make preset customization and declared dsh plugin loading usable and
  testable from user roots and alternate composition files.
- M4: validate the official dsh terminal capability on Linux ARM64 and macOS
  ARM64, including ownership, PTY lifecycle, signals, and cleanup.
- M5: add only domain capabilities that dsh-TUI already exposes or that have a
  separate rein decision; do not reintroduce a second execution plane.
