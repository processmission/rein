<div align="center">
  <h1>rein</h1>
  <p><strong>Composable agents, built for the edge.</strong></p>
  <p>A focused terminal agent harness for endpoint coding workflows.</p>

  <p>
    <a href="https://github.com/processmission/rein/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f" alt="MIT License"></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-339933?logo=nodedotjs&logoColor=white" alt="Node.js 24 or newer"></a>
    <img src="https://img.shields.io/badge/platform-Linux%20ARM64%20%7C%20macOS%20ARM64-0a7bbb" alt="Linux ARM64 and macOS ARM64">
    <img src="https://img.shields.io/badge/runtime-TypeScript%20%2B%20ESM-3178c6?logo=typescript&logoColor=white" alt="TypeScript and ESM">
  </p>

  <p><a href="README.zh.md">中文文档</a></p>
</div>

rein is a small terminal coding agent built on the public modules of
[DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh-app-boot)
(dsh). It gives a selected Agent preset a fluent endpoint front door while
leaving agent execution, shell, PTY, approval, and session persistence to dsh.

## ✨ What makes rein different

| 🧩 Preset-first | 🔌 dsh-native | 🖥️ Endpoint-ready |
| --- | --- | --- |
| Compose persona, tools, context, and compaction for a specific kind of work. | Use dsh's official shell, terminal, session, approval, and plugin seams. | Run a line-oriented REPL on Linux ARM64 and macOS ARM64 with no full-screen TUI. |

## ⚡ Quick start

### Install from GitHub

Requires Node.js 24 or newer.

```sh
curl -fsSL https://raw.githubusercontent.com/processmission/rein/main/install.sh | sh
```

The installer downloads the current source archive, installs dependencies in a
temporary staging directory, builds `dist/bin.js`, and registers the `rein`
command in a user-writable bin directory. No package-registry publication or
manual build step is required.

To install a different branch or tag:

```sh
curl -fsSL https://raw.githubusercontent.com/processmission/rein/main/install.sh \
  | REIN_REF=dev sh
```

### Configure credentials

Use an environment variable:

```sh
export DEEPSEEK_API_KEY=your-key
```

Or store the key in `~/.rein/.credentials.yaml` with mode `0600`.

### Start

```sh
# Interactive REPL
rein

# One-shot request
rein --ask "inspect this project and summarize its architecture"
```

## 🧭 Everyday interaction

```text
❯ inspect the current repository
```

- Press `Tab` after `/` or a command prefix for live command completion.
- Type `/` and press Enter, or use `/help <text>`, to search commands.
- End a physical line with `\` to continue one logical prompt on the next line.
- Use Up/Ctrl+P to recall accepted input from `~/.rein/history.jsonl`.
- Press Ctrl+C, or Escape while an Agent turn is running, to cancel it.

Common commands:

| Command | Purpose |
| --- | --- |
| `/status` | Show session, model, cwd, and token state. |
| `/resume` | Resume a saved session. |
| `/new` | Start a fresh session. |
| `/model` | Inspect or switch the model route. |
| `/preset` | Inspect or switch the Agent preset. |
| `/skills` | List available skills. |
| `/trace` | Inspect the event and tool timeline. |
| `/help` | Search the command catalog. |

For local shell interaction, `!command` runs through the dsh shell seam and
`!!command` also sends the captured output back as model context.

## 🧠 Agent presets

Presets are rein's main model-performance unit. A preset can define the
persona, tool roster, terminal capabilities, context guidance, and compaction
policy used for a particular workflow.

- `minimal` is the only built-in preset and is immutable.
- User presets are copy-derived and live under `~/.rein/.agent-presets`.
- Custom dsh plugins are declared by the selected Cordis composition; rein does
  not introduce a second plugin format.

The built-in `minimal` preset combines dsh's persistent Bash tool over the
official terminal/PTy seam with filesystem, task, skill, goal, plan, subagent,
and terminal capabilities.

## 🔧 Runtime capabilities

```mermaid
flowchart LR
    C[CLI / REPL] --> B[rein boot]
    P[Agent preset] --> A[dsh Agent]
    B --> A
    A --> S[dsh shell seam]
    A --> T[dsh terminal seam]
    A --> L[dsh session JSONL]
    A --> X[dsh plugin registry]
```

- **Shell:** bounded commands use the official dsh shell path.
- **Terminal:** persistent state and interactive stdin use dsh's PTY-backed
  terminal capability.
- **Sessions:** dsh owns append-only JSONL records, compression, resume, and
  compaction.
- **Approval:** all permission decisions flow through `dsh-user-approval`.
- **Extensions:** dsh Cordis composition, command registry, skills, and Agent
  presets remain the extension points.

rein owns the endpoint layout, CLI arguments, REPL presentation, and adapters
that translate dsh events and domain operations into line-oriented output. It
does not provide a second shell, PTY, approval, or session implementation.

## 📁 Configuration and data

| Scope | Location | Contents |
| --- | --- | --- |
| Global | `~/.rein/` | dsh settings, credentials, presets, skills, history, and fallback data. |
| Project | `<project>/.rein/` | Project skills, session records, and traces. |
| Composition | `~/.rein/cordis.yml` | The active dsh Cordis composition. |

rein sets the official `DSH_HOME` input to `~/.rein`, preserving dsh's original
file names without using the default `~/.dsh`. Project configuration,
credentials, and presets are not silently merged into a second layer.

## 🛠️ Development

```sh
pnpm install
pnpm lint
pnpm test
pnpm build
```

Run the local build:

```sh
make run
make cli ARGS='--ask "run the tests"'
```

To register a checked-out build as the global `rein` command:

```sh
pnpm add -g .
```

Architecture decisions live in [DESIGN.md](DESIGN.md). Development conventions
live in [AGENTS.md](AGENTS.md). The Chinese guide is available in
[README.zh.md](README.zh.md).

## 📄 License

MIT
