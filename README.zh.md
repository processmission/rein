# rein

rein 是一个构建在 [DeepSeek
Harness](https://www.npmjs.com/package/@deepseek-ai/dsh-app-boot)（dsh）之上的极简端侧编码 Agent。它只组合 dsh 的公开能力与必要的端侧适配，目标平台是 Linux ARM64 与 macOS ARM64；RISC-V64 在所选 dsh provider 可用时支持。

[English](https://github.com/processmission/rein/blob/main/README.md) | 中文

## 功能

- 支持交互式终端会话，也支持单次提问后退出。
- 使用 dsh shell seam 执行受控命令，并通过官方持久 Bash 工具使用 dsh terminal seam。
- 按当前 preset 挂载 dsh 官方的文件、编辑器、任务、skill、goal、plan、
  subagent 与 terminal 工具。
- 提供覆盖会话、workspace、模型、provider、设置、权限、skill、plugin 和
  trace 的行式命令交互。
- 会话以只追加 JSONL 记录，并使用 zstd 压缩。
- 支持项目级会话、痕迹和用户 preset。
- 命令审批统一经 `dsh-user-approval`。
- 只内置由公开 dsh 模块组合而成的 `minimal` preset。

## 安装

需要 Node.js 24 或更高版本。

```sh
curl -fsSL https://raw.githubusercontent.com/processmission/rein/main/install.sh | sh
```

安装器会从 GitHub 下载当前源码，在临时 staging 目录中自动安装依赖并
构建 `dist/bin.js`，最后把 `rein` 注册到用户可写的 bin 目录。不需要包仓库
账号。可以通过 `REIN_REF` 指定分支或 tag，通过 `REIN_BIN_DIR` 指定命令目录。

如果已经有本地 checkout，也可以执行：

```sh
pnpm install
make build
pnpm add -g .
```

## 使用

进入交互会话：

```sh
rein
```

REPL 使用 `❯ ` 表示新输入，使用 `… ` 表示续行。物理行末输入 `\` 后回车，
下一行仍属于同一个逻辑提示词。已接受的输入按 workspace 记录在私有的
`~/.rein/history.jsonl`，重启后仍可通过方向键或 Ctrl+P 找回。

输入 `/` 或命令前缀后按 Tab，可以补全当前 dsh command registry 中的命令。
多个候选会按“命令 / 说明 / 标签”对齐，并根据终端宽度裁切，最多显示 20 项。
直接提交 `/` 或使用 `/help <关键词>` 可以搜索命令；skill 继续参与补全并可通过
`/skills` 查看，但不会再把 Help 刷满。

常用命令包括 `/status`、`/resume`、`/tree`、`/fork`、`/trace`、`/workspace`、
`/settings`、`/model`、`/preset`、`/skills`、`/plugins` 和 `/help`。原来需要
选择器的操作会输出编号列表，既可以输入编号，也可以输入完整名称。
`/trace inspect <seq>` 与 `/trace aggregate` 提供当前会话的文本诊断。

`!command` 会通过 dsh shell seam 执行本地命令并打印输出；`!!command` 还会
把捕获的输出作为模型上下文继续发送。

执行一次提问后退出：

```sh
rein --ask "run the tests"
# 简写形式：
rein "run the tests"
rein ask "run the tests"
```

恢复已经保存的会话：

```sh
rein ask --resume <session-id> "continue from the last step"
```

常用运行参数：

```text
--model <id>       只为本次运行选择模型。
--preset <id>      只为本次运行选择 preset。
--resume <id>      恢复已经保存的会话。
--config <path>    使用指定的 cordis.yml。
--yes              自动批准 dsh approval request。
--version          打印版本号。
--help             打印命令帮助。
```

`--yes` 只适合已经受信任的调用。非交互输入默认拒绝审批请求，只有显式传入该参数才会自动放行。

## 配置与数据

- 凭证优先读取 `DEEPSEEK_API_KEY`，其次读取
  `~/.rein/.credentials.yaml`。凭证文件应设置为 `0600`、支持热加载，且始终只放在全局目录。
- rein 通过 `DSH_HOME=~/.rein` 重定位 Harness home，dsh 的原始目录名保持
  不变：`settings.yaml`、`.credentials.yaml`、`.env`、`skills/` 和
  `.agent-presets/`。rein 只额外保存直接启动用的 `cordis.yml`、偏好、
  `history.jsonl` 和兜底数据。
- 项目通过创建 `.rein` 启用项目层；项目 `skills/`、`sessions/` 和 `traces/`
  保存在这里，不另建项目 settings、凭证、composition 或 preset 层。
- `--config` 可以为单次运行覆盖全局 `~/.rein/cordis.yml`。
- 只有 `minimal` 是内置 preset；dsh 通过 `~/.rein/.agent-presets` 查找和写入用户 preset。

普通命令使用 dsh shell seam；需要持久状态或交互式输入时使用 dsh terminal seam。rein 不再自研第二套 shell 或 PTY 实现，部署必须显式提供所选 preset 需要的 dsh provider。

## 开发

```sh
pnpm install
pnpm lint       # TypeScript 检查
pnpm test       # 构建并运行完整测试套件
pnpm build      # 构建 dist/bin.js
```

不安装全局命令，直接运行本地构建：

```sh
pnpm build
./dist/bin.js --help
```

也可以使用 Makefile：

```sh
make run
make run ARGS='ask "run the tests"'
make cli ARGS='--ask "run the tests"'
make cli ARGS='"run the tests"'
make cli ARGS='--model deepseek-v4-flash "检查这个项目"'
```

架构决策记录在 [DESIGN.md](DESIGN.md)，开发约定记录在 [AGENTS.md](AGENTS.md)。

## 许可证

MIT
