/**
 * Line-oriented REPL front door for the dsh-TUI-derived domain channel.
 *
 * The channel owns session actions, model/preset routing, workspace and
 * provider adapters, subagents, settings and extension seams. This module
 * only translates those operations into readline prompts and text. Ordinary
 * prompts still enter `Agent.followup()` through the channel; slash commands
 * enter dsh-commands so their lifecycle is logged by dsh.
 *
 * @module rein/plugins/repl
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { UserQuestionError, type AskUserQuestionAnswer, type AskUserQuestionItem, type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import type { ReinRuntime } from '../boot.js'
import { LOCAL_COMMANDS, HIDDEN_COMMANDS, isHiddenCommandName, localizedDescription, parseCommandName } from '../commands.js'
import {
    createChannel,
    type Channel,
    type ChatRow,
    type PresetOption,
} from '../dsh-adapter/channel.js'
import { runProviderWizard } from '../dsh-adapter/providerWizard.js'
import { flattenTree, filterTree, type FlatNode, type SessionTreeData, type TreeFilter } from '../dsh-adapter/sessionTree.js'
import { aggregate, buildTrajectory, inspectNode } from '../dsh-adapter/trajectory/index.js'
import { createLiveAgent, createPresenter, resumeLiveAgent, selectModelPreset, type LiveAgent } from '../driver.js'
import { getLang, isLang, readLangPref, setLang, writeLangPref } from '../i18n.js'
import { PRESET_NAMES } from '../components/activityFrames.js'
import { SESSION_COLOR_NAMES } from '../cc/sessionColors.js'
import { readActivityFrames } from '../activityPrefs.js'
import { planReload } from '../reload.js'
import { readEffortPref } from '../effortPrefs.js'
import { readModelPref } from '../modelPrefs.js'
import { readPresetPref } from '../presetPrefs.js'
import { PromptHistoryStore } from '../promptHistory.js'
import { readThemePref, writeThemePref } from '../themePrefs.js'
import { AUTO_THEME_NAME, THEME_NAMES, setActiveThemeName } from '../theme.js'
import { listCustomThemes } from '../customTheme.js'
import { pickRandomTip, TIPS } from '../tips.js'
import { exportTrace, renderInlineSummary } from '../trace.js'
import type { ReinTerminal, TerminalCompleter } from '../term.js'

export const name = 'repl'
export const inject = ['commands', 'approval']

interface ReplRuntime {
    start(term: ReinTerminal, options: ReplOptions): Promise<number>
}

declare module '@deepseek-ai/cordis' {
    interface Context {
        reinRepl: ReplRuntime
    }
}

export interface ReplOptions {
    readonly model?: string | null
    readonly preset?: string | null
    readonly resume?: string | null
}

const HELP_MAX_ITEMS = 20
const FEATURED_HELP_COMMANDS = [
    'help',
    'new',
    'resume',
    'model',
    'preset',
    'status',
    'context',
    'compact',
    'rewind',
    'fork',
    'rename',
    'cost',
    'skills',
    'settings',
    'provider',
    'login',
    'permission',
    'workspace',
    'trace',
    'exit',
] as const

function success(text?: string): CommandResult {
    return text === undefined ? { kind: 'success' } : { kind: 'success', text }
}

function failure(text: string): CommandResult {
    return { kind: 'error', text }
}

function formatTokens(value: number): string {
    return new Intl.NumberFormat('en-US').format(value)
}

function clip(text: string, limit = 180): string {
    const flat = text.replace(/\s+/gu, ' ').trim()
    return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`
}

function splitArgs(input: string): string[] {
    return input.trim().split(/\s+/u).filter(Boolean)
}

function parseValue(input: string): string | number | boolean {
    const value = input.trim()
    if (value === 'true') return true
    if (value === 'false') return false
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) return Number(value)
    try {
        return JSON.parse(value) as string | number | boolean
    } catch {
        return value
    }
}

/** A text implementation of the official dsh user-questions seam. */
class TextQuestionProvider {
    private queue: Promise<void> = Promise.resolve()

    constructor(private readonly term: ReinTerminal) {}

    ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
        const run = this.queue.then(() => this.runBatch(request))
        this.queue = run.then(() => undefined, () => undefined)
        return run
    }

    private async runBatch(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
        const answers: AskUserQuestionAnswer['answers'] = []
        for (const item of request.questions) {
            if (request.signal?.aborted) throw new UserQuestionError('the question was cancelled', 'ASK_ABORTED')
            answers.push(await this.askOne(item, request.signal))
        }
        return { answers }
    }

    private async askOne(item: AskUserQuestionItem, signal?: AbortSignal): Promise<AskUserQuestionAnswer['answers'][number]> {
        this.term.out(`? ${item.header === undefined ? '' : `${item.header}: `}${item.question}`.trimEnd())
        if (item.detail !== undefined && item.detail !== '') this.term.out(`  ${item.detail}`)
        for (const [index, option] of (item.options ?? []).entries()) {
            this.term.out(`  ${index + 1}. ${option.label}${option.description === undefined ? '' : ` — ${option.description}`}`)
        }
        const prompt = item.options === undefined || item.options.length === 0
            ? 'answer> '
            : item.multiSelect === true ? 'select (1,2 or text)> ' : 'select (number or text)> '
        const answer = (await this.term.question(prompt)).trim()
        if (signal?.aborted) throw new UserQuestionError('the question was cancelled', 'ASK_ABORTED')
        if (item.options === undefined || item.options.length === 0) {
            return { id: item.id, selected: [], ...(answer === '' ? {} : { custom: answer }) }
        }
        const selected: string[] = []
        const custom: string[] = []
        for (const token of item.multiSelect === true ? answer.split(',').map(value => value.trim()).filter(Boolean) : [answer]) {
            const index = Number(token)
            if (Number.isInteger(index) && index >= 1 && index <= item.options.length) {
                selected.push(item.options[index - 1]!.label)
                if (item.multiSelect !== true) break
                continue
            }
            const option = item.options.find(candidate => candidate.label.toLowerCase() === token.toLowerCase())
            if (option !== undefined) selected.push(option.label)
            else if (token !== '') custom.push(token)
        }
        return {
            id: item.id,
            selected: [...new Set(selected)],
            ...(custom.join(', ') === '' ? {} : { custom: custom.join(', ') }),
        }
    }
}

let activeController: ReplController | undefined

class ReplController {
    private channel: Channel | undefined
    private exited = false
    private exitCode = 0
    private readonly questionProvider: TextQuestionProvider
    private readonly seenRows = new WeakSet<object>()
    private lastNotificationId = 0
    private modelOverride: string | null
    private presetOverride: string | null
    private themeName = readThemePref() ?? AUTO_THEME_NAME
    private thinkingVisible = true
    private vimMode = false
    private unsubscribeChannel: (() => void) | undefined
    private promptHistory: PromptHistoryStore | undefined
    private historyWarningShown = false
    private terminalTitle = ''

    constructor(
        private readonly ctx: Context,
        private readonly term: ReinTerminal,
        options: ReplOptions,
    ) {
        this.questionProvider = new TextQuestionProvider(term)
        this.modelOverride = options.model ?? null
        this.presetOverride = options.preset ?? null
    }

    get current(): Channel {
        if (this.channel === undefined) throw new Error('rein: REPL channel is not ready')
        return this.channel
    }

    ownsAgent(agent: Agent): boolean {
        return this.channel?.agent === agent
    }

    stop(): void {
        this.exited = true
    }

    private outputChannelChanges(): void {
        const channel = this.channel
        if (channel === undefined) return
        this.syncTerminalTitle()
        for (const row of channel.rows) {
            if (this.seenRows.has(row)) continue
            this.seenRows.add(row)
            if (row.kind === 'local' || row.kind === 'local-output') this.term.out(row.text)
        }
        for (const notice of channel.notifications) {
            if (notice.id <= this.lastNotificationId) continue
            this.lastNotificationId = notice.id
            if (notice.color === 'error') this.term.err(notice.text)
            else this.term.out(notice.text)
        }
    }

    private syncTerminalTitle(): void {
        const channel = this.channel
        if (channel === undefined) return
        const identity = channel.sessionTitle.trim() || channel.agentId.slice(0, 8)
        const title = `rein · ${identity} · ${channel.provider}/${channel.model}`
        if (title === this.terminalTitle) return
        this.terminalTitle = title
        this.term.setTitle(title)
    }

    private recordAcceptedInput(text: string): void {
        const history = this.promptHistory
        const channel = this.channel
        if (history === undefined || channel === undefined) return
        const result = history.append(channel.cwd, text)
        if (result.warning !== undefined && !this.historyWarningShown) {
            this.historyWarningShown = true
            this.term.err(`rein: prompt history: ${result.warning}`)
        }
    }

    private complete(line: string): ReturnType<TerminalCompleter> {
        const channel = this.channel
        if (channel === undefined || !line.startsWith('/')) return [[], line]
        const completions = channel.commandCompletions(line)
        if (completions.length <= 1) return [completions.map(completion => completion.replacement), line]

        // Node readline uses the same strings for common-prefix insertion and
        // candidate display. Multiple matches can therefore carry a formatted
        // description row safely; a single match above remains the exact text
        // inserted into the composer. Keep one row for the overflow hint so a
        // broad prefix never floods the terminal or acquires a false common
        // prefix from a truncated candidate set.
        const overflow = completions.length > HELP_MAX_ITEMS
        const visible = completions.slice(0, overflow ? HELP_MAX_ITEMS - 1 : HELP_MAX_ITEMS)
        const nameWidth = Math.min(30, Math.max(8, ...visible.map(completion => completion.commandLine.length)))
        const descriptionWidth = Math.max(20, Math.min(72, this.term.columns - nameWidth - 7))
        const rows = visible.map(completion => {
            const tag = completion.tag === undefined ? '' : `  [${clip(completion.tag, 24)}]`
            return `${completion.commandLine.padEnd(nameWidth)}  ${clip(localizedDescription(completion), descriptionWidth)}${tag}`
        })
        if (overflow) {
            rows.push(`${line.padEnd(nameWidth)}  … ${completions.length - visible.length} more; keep typing`)
        }
        return [rows, line]
    }

    private async choose<T>(
        title: string,
        rows: readonly T[],
        raw: string,
        display: (row: T, index: number) => string,
        key: (row: T) => string,
    ): Promise<T | undefined> {
        const requested = raw.trim()
        if (requested !== '') {
            const index = Number(requested)
            if (Number.isInteger(index) && index >= 1 && index <= rows.length) return rows[index - 1]
            const normalized = requested.toLowerCase()
            const found = rows.find(row => key(row).toLowerCase() === normalized)
            if (found !== undefined) return found
            this.term.err(`rein: no ${title} matches ${requested}`)
            return undefined
        }
        if (rows.length === 0) {
            this.term.out(`(${title}: none)`)
            return undefined
        }
        this.term.out(`${title}:`)
        for (const [index, row] of rows.entries()) this.term.out(`  ${index + 1}. ${display(row, index)}`)
        if (!this.term.interactive) return undefined
        const answer = await this.term.question(`${title} select> `)
        if (answer.trim() === '' || answer.trim().toLowerCase() === 'q' || answer.trim().toLowerCase() === 'cancel') return undefined
        return await this.choose(title, rows, answer, display, key)
    }

    private local(title: string, lines: readonly string[]): void {
        this.current.pushLocal(title, lines)
    }

    private async promptTitle(): Promise<string> {
        return (await this.term.question('title> ')).trim()
    }

    private async promptTreeAction(data: SessionTreeData, flat: readonly FlatNode[], raw: string): Promise<CommandResult> {
        let input = raw.trim()
        if (input === '' && this.term.interactive) input = (await this.term.question('tree action [rewind|fork|adopt] <n> (blank closes)> ')).trim()
        if (input === '') return success()
        const parts = splitArgs(input)
        const action = parts[0]!.toLowerCase()
        if (action === 'list' || action === 'show') return success()
        if (action !== 'rewind' && action !== 'fork' && action !== 'adopt') return failure(`rein: tree action must be rewind, fork, or adopt`)
        const target = await this.choose(
            'tree entry',
            flat.filter(item => item.node.entry !== null),
            parts[1] ?? '',
            item => `${item.node.entry?.sessionId.slice(0, 8) ?? '?'} ${clip(item.node.entry?.text ?? '')}`,
            item => `${item.node.entry?.sessionId}:${item.node.entry?.seq}`,
        )
        if (target?.node.entry === null || target?.node.entry === undefined) return success()
        const mode = action === 'rewind' ? 'rewind' : 'fork'
        const restored = await this.current.rewindToNode(target.node.entry.sessionId, target.node.entry.seq, mode)
        if (restored !== null) this.term.out(`reopened prompt: ${restored}`)
        return success()
    }

    private renderTree(data: SessionTreeData, raw: string): Promise<CommandResult> {
        const parts = splitArgs(raw)
        const filterName: TreeFilter = parts[0] === 'default' || parts[0] === 'no-tools' || parts[0] === 'user-only' || parts[0] === 'all'
            ? parts.shift()! as TreeFilter
            : 'default'
        const query = parts[0] ?? ''
        const flat = filterTree(flattenTree(data.roots, data.activeLeafId), data.activeLeafId, filterName, query)
        const lines = flat.map((item, index) => {
            const entry = item.node.entry
            const marker = item.node.id === data.activeLeafId ? '•' : ' '
            const prefix = `${'  '.repeat(item.indent)}${item.showConnector ? item.isLast ? '└─' : '├─' : ''}`
            return `${index + 1}. ${marker} ${prefix}[${entry?.sessionId.slice(0, 8) ?? 'session'}] ${entry?.kind ?? 'branch'} ${clip(entry?.text ?? '(empty)')}`
        })
        this.local('/tree', [
            `${data.sessionCount} session(s)${data.truncated ? ' · truncated' : ''}`,
            ...lines,
            'Actions: /tree rewind <n> · /tree fork <n> · /tree adopt <n>',
        ])
        return this.promptTreeAction(data, flat, parts.length > 0 ? parts.join(' ') : '')
    }

    private async workspaceResult(result: Awaited<ReturnType<Channel['runWorkspaceCommand']>>): Promise<CommandResult> {
        if (result === undefined) return success()
        if (result.kind === 'target') {
            await this.current.switchWorkspace(result.target)
            return success()
        }
        const choice = await this.choose(
            result.title,
            result.choices,
            '',
            (item) => `${item.label}${item.description === undefined ? '' : ` — ${item.description}`}`,
            item => item.id,
        )
        if (choice === undefined) return success()
        if (choice.input !== undefined) {
            const value = await this.term.question(`${choice.input.placeholder ?? choice.label}> `)
            return await this.workspaceResult(await choice.input.submit(value))
        }
        return await this.workspaceResult(await choice.choose())
    }

    private async runSettings(raw: string): Promise<CommandResult> {
        const host = this.current.settingsHost()
        if (host === undefined) return failure('rein: settings service is unavailable')
        const namespaces = host.listNamespaces()
        const lines = namespaces.map(entry => `${entry.ns} · ${entry.applies} · revision ${entry.revision}`)
        for (const section of this.current.settingsSections()) {
            lines.push(`${section.ns}: ${section.title}`)
            for (const field of section.fields) lines.push(`  ${field.path.join('.')} · ${field.label}`)
        }
        const input = raw.trim()
        if (input === '') {
            this.local('/settings', [...lines, 'Edit: /settings set <namespace>.<path>=<value>'])
            if (!this.term.interactive) return success()
            const edit = (await this.term.question('settings edit (blank closes)> ')).trim()
            if (edit === '') return success()
            return await this.runSettings(`set ${edit}`)
        }
        const match = /^set\s+([^=\s]+)=(.*)$/isu.exec(input)
        if (match === null) return failure('rein: settings syntax is /settings set namespace.path=value')
        const path = match[1]!.split('.').filter(Boolean)
        const ns = path.shift()
        if (ns === undefined || path.length === 0) return failure('rein: settings path must include a namespace and field')
        const descriptor = namespaces.find(entry => entry.ns === ns)
        if (descriptor === undefined) return failure(`rein: settings namespace ${ns} is unavailable`)
        try {
            await host.write(ns, [{ op: 'set', path, value: parseValue(match[2]!) }], descriptor.revision)
            return success(`settings updated: ${ns}.${path.join('.')} `)
        } catch (error) {
            return failure(`rein: settings write failed: ${error instanceof Error ? error.message : String(error)}`)
        }
    }

    async executeLocal(commandName: string, rawInput: string): Promise<CommandResult> {
        const channel = this.current
        const args = splitArgs(rawInput)
        switch (commandName) {
            case 'help': {
                const catalog = channel.commandList.filter(command => command.skill !== true)
                const skillCount = channel.commandList.length - catalog.length
                const query = rawInput.trim().toLowerCase()
                const matches = query === ''
                    ? FEATURED_HELP_COMMANDS.flatMap(name => {
                        const command = catalog.find(candidate => candidate.name === name)
                        return command === undefined ? [] : [command]
                    })
                    : query === 'all'
                      ? catalog
                      : catalog.filter(command => {
                          const description = localizedDescription(command)
                          return command.name.toLowerCase().includes(query)
                              || description.toLowerCase().includes(query)
                      })
                const shown = matches.slice(0, HELP_MAX_ITEMS)
                const nameWidth = Math.min(24, Math.max(4, ...shown.map(command => command.name.length + 1)))
                const qualifier = query === '' ? 'common' : `matching “${clip(rawInput.trim(), 40)}”`
                const lines = [
                    `Commands ${catalog.length} · ${matches.length} ${qualifier}${matches.length > shown.length ? ` · showing ${shown.length}` : ''}`,
                    ...shown.map(command => {
                        const name = `/${command.name}`.padEnd(nameWidth)
                        const tag = command.tag === undefined ? '' : ` [${command.tag}]`
                        return `  ${name} ${clip(localizedDescription(command), 96)}${tag}`
                    }),
                    ...(shown.length === 0 ? ['  (no matching commands)'] : []),
                    `Search: /help <text> · all commands: /help all · complete: Tab · skills: /skills (${skillCount})`,
                ]
                this.local('/help', lines)
                return success()
            }
            case 'new': {
                const ok = await channel.newSession()
                return ok ? success(`session ${channel.agentId} · model ${channel.model} · preset ${channel.agentPreset ?? '(default)'}`) : failure('rein: unable to start a new session')
            }
            case 'clear':
                channel.clear()
                return success()
            case 'compact':
                channel.compact()
                return success('compaction requested')
            case 'resume': {
                const sessions = (await channel.listSessions()).filter(session => session.id !== channel.agentId)
                if (args[0] === channel.agentId) return success(`already on session ${channel.agentId}`)
                const selected = args.length > 0
                    ? sessions.find(session => session.id === args[0])
                    : await this.choose('session', sessions, '', session => `${session.id} · ${clip(session.title.text)} · ${session.cwd}`, session => session.id)
                const id = selected?.id ?? (args.length > 0 ? args[0] : undefined)
                if (id === undefined) return success()
                const result = await channel.resumeTo(id)
                if (!result.ok) {
                    this.exitCode = 1
                    return failure(result.reason === 'failed' ? result.error : `resume ${result.reason}`)
                }
                return success(`resumed ${channel.agentId} · model ${channel.model} · preset ${channel.agentPreset ?? '(default)'}`)
            }
            case 'rename': {
                const title = rawInput.trim() || await this.promptTitle()
                if (title === '') return success()
                channel.renameSession(title)
                return success(`renamed: ${title}`)
            }
            case 'recap': {
                let streamed = false
                const result = await channel.recapRecent({ onText: delta => { this.term.write(delta); streamed = true } })
                if (streamed) this.term.write('\n')
                if (result.error !== undefined) return failure(result.error)
                return success(result.title === undefined ? result.summary ?? '(no recap)' : `${result.summary ?? '(no recap)'}\nproposed title: ${result.title}`)
            }
            case 'rewind': {
                const rows = channel.rows.filter(row => row.kind === 'user' && row.label === undefined).slice().reverse()
                const selected = await this.choose('rewind message', rows, args[0] ?? '', row => `${row.seq ?? '?'} · ${clip(row.text)}`, row => String(row.seq ?? row.id))
                if (selected === undefined) return success()
                const restored = await channel.rewindTo(selected)
                return restored === null ? failure('rein: rewind was not completed') : success(`reopened prompt: ${restored}`)
            }
            case 'tree': {
                const data = await channel.buildSessionTree()
                return data === null ? failure('rein: session tree is unavailable') : await this.renderTree(data, rawInput)
            }
            case 'fork':
                return await channel.forkSession() ? success('session fork created') : failure('rein: session fork was not created')
            case 'export': {
                if (rawInput.trim() === 'trace') {
                    const runtime = this.ctx.get('reinRuntime') as ReinRuntime
                    const path = exportTrace({ header: channel.agent.session.header, events: channel.traceEvents() }, runtime.tracesRoot)
                    return success(`trace written to ${path}`)
                }
                const path = channel.exportSession()
                return path === null ? failure('rein: export failed') : success(`export written to ${path}`)
            }
            case 'trace': {
                if (rawInput.trim() === 'export') {
                    const runtime = this.ctx.get('reinRuntime') as ReinRuntime
                    const path = exportTrace({ header: channel.agent.session.header, events: channel.traceEvents() }, runtime.tracesRoot)
                    return success(`trace written to ${path}`)
                }
                const events = channel.traceEvents()
                const build = buildTrajectory(events)
                const traceArgs = splitArgs(rawInput)
                if (traceArgs[0] === 'inspect') {
                    const sequence = Number(traceArgs[1])
                    const node = build.nodes.find(item => item.seq === sequence)
                    if (node === undefined) return failure(`rein: no trajectory node at seq ${traceArgs[1] ?? '(missing)'}`)
                    const detail = inspectNode(node, events)
                    return success([
                        `${detail.title}${detail.facts.length === 0 ? '' : ` · ${detail.facts.join(' · ')}`}`,
                        ...detail.sections.flatMap(section => [`${section.title}:`, section.body]),
                    ].join('\n'))
                }
                if (traceArgs[0] === 'aggregate' || traceArgs[0] === 'hotspots') {
                    const totals = aggregate(build)
                    return success([
                        `turns ${totals.totals.turns} · steps ${totals.totals.steps} · calls ${totals.totals.calls} · errors ${totals.totals.errors}`,
                        'tools:',
                        ...totals.tools.slice(0, 12).map(item => `  ${item.label} · ${item.count} · ${item.totalMs}ms`),
                        'turns:',
                        ...totals.turns.slice(0, 12).map(item => `  ${item.label} · ${item.totalMs}ms`),
                    ].join('\n'))
                }
                return success([
                    renderInlineSummary({ header: channel.agent.session.header, events }),
                    `trajectory ${build.counts.rows} rows · ${build.counts.errors} errors · ${build.counts.retries} retries`,
                    ...build.nodes.slice(-60).map(node => `${node.seq} ${node.kind} ${node.label}${node.status === undefined ? '' : ` · ${node.status}`}${node.durationMs === undefined ? '' : ` · ${node.durationMs}ms`}`),
                ].join('\n'))
            }
            case 'btw': {
                const question = rawInput.trim()
                if (question === '') return failure('rein: /btw requires a question')
                let streamed = false
                const result = await channel.sideQuestion(question, { onText: delta => { this.term.write(delta); streamed = true } })
                if (streamed) this.term.write('\n')
                return result.answer === null ? failure(result.error ?? 'rein: side question failed') : success(result.answer)
            }
            case 'context': {
                const context = channel.loadedContext
                if (context === undefined) {
                    this.local('/context', ['loaded context is still assembling; retry /context'])
                    return success()
                }
                this.local('/context', [
                    ...context.sections.map(item => `section ${item.name}: ${clip(item.text)}`),
                    ...context.contexts.map(item => `context ${item.name}: ${clip(item.text)}`),
                    ...context.files.map(item => `file ${item.displayPath}`),
                    ...context.skills.map(item => `skill ${item.name}: ${item.description}`),
                    ...context.tools.map(item => `tool ${item.name}: ${item.description}`),
                ])
                return success()
            }
            case 'status': {
                const state = channel.working || channel.status === 'running' ? 'working' : channel.status
                const pct = channel.contextWindow === undefined ? '' : ` · context ${Math.round((channel.tokens.input / channel.contextWindow) * 100)}%`
                this.local('/status', [
                    `session ${channel.agentId} · ${state}`,
                    `model ${channel.provider}/${channel.model} · preset ${channel.agentPreset ?? '(default)'}`,
                    `cwd ${channel.displayCwd}${channel.gitBranch === undefined ? '' : ` · git ${channel.gitBranch}`}`,
                    `tokens ${formatTokens(channel.tokens.input)} in / ${formatTokens(channel.tokens.output)} out${pct}`,
                    ...(channel.sessionTitle === '' ? [] : [`title ${channel.sessionTitle}`]),
                ])
                return success()
            }
            case 'cost':
            case 'tokens':
                return success(`tokens ${formatTokens(channel.tokens.input)} in / ${formatTokens(channel.tokens.output)} out${channel.lastUsage === undefined ? '' : ` · last input ${formatTokens(channel.lastUsage.input)}`}`)
            case 'config': {
                const runtime = this.ctx.get('reinRuntime') as ReinRuntime
                return success([
                    `home ${runtime.home}`,
                    `project ${runtime.projectRoot ?? '(none)'}`,
                    `config ${runtime.configPath}`,
                    `settings ${runtime.home}/settings.yaml`,
                    `credentials ${runtime.home}/.credentials.yaml`,
                    `presets ${runtime.home}/.agent-presets`,
                    `skills ${runtime.skillRoots.join(', ')}`,
                    `history ${this.promptHistory?.path ?? `${runtime.home}/history.jsonl`}`,
                    `sessions ${runtime.sessionsRoot}`,
                    `traces ${runtime.tracesRoot}`,
                ].join('\n'))
            }
            case 'doctor':
                this.local('/doctor', channel.doctorInfo())
                return success()
            case 'settings':
                return await this.runSettings(rawInput)
            case 'init': {
                const result = channel.initWorkspace()
                return result === null ? failure('rein: cannot create AGENTS.md') : success(result === 'exists' ? 'AGENTS.md already exists' : `created ${result}`)
            }
            case 'agents':
                this.local('/agents', await channel.listSubagents())
                return success()
            case 'activity': {
                const subcommand = args[0]
                if (subcommand === 'status') return success(`activity ${channel.activityFrames ?? 'default'}`)
                const name = subcommand === 'frames' ? args[1] : subcommand
                if (name !== undefined) return channel.setActivityFrames(name) ? success(`activity ${name}`) : failure(`rein: unknown activity preset ${name}`)
                const selected = await this.choose('activity preset', PRESET_NAMES, '', item => item === channel.activityFrames ? `${item} (current)` : item, item => item)
                if (selected !== undefined) channel.setActivityFrames(selected)
                return success()
            }
            case 'preset': {
                if (args[0] === 'status') return success(`preset ${channel.agentPreset ?? '(default)'}`)
                const presets = await channel.listPresets()
                const selected = await this.choose('preset', presets, args[0] ?? '', item => `${item.id}${item.id === channel.agentPreset ? ' (current)' : ''}${item.description === undefined ? '' : ` · ${item.description}`}`, item => item.id)
                if (selected === undefined) return success()
                return await channel.switchPreset(selected.id) ? success(`preset ${selected.id}`) : failure(`rein: preset ${selected.id} could not be applied`)
            }
            case 'model': {
                const models = await channel.listModels()
                const spec = args[0]
                if (spec !== undefined) {
                    const slash = spec.indexOf('/')
                    const provider = slash < 0 ? channel.provider : spec.slice(0, slash)
                    const model = slash < 0 ? spec : spec.slice(slash + 1)
                    if (model === '') return failure('rein: /model expects provider/model')
                    if (models.length > 0 && !models.some(item => item.provider === provider && item.id === model)) return failure(`rein: unknown model ${spec}`)
                    return await channel.switchModel(provider, model) ? success(`model ${provider}/${model}`) : failure(`rein: model switch failed for ${provider}/${model}`)
                }
                const selected = await this.choose('model', models, '', item => `${item.provider}/${item.id} · ${item.name}`, item => `${item.provider}/${item.id}`)
                if (selected === undefined) return success()
                return await channel.switchModel(selected.provider, selected.id) ? success(`model ${selected.provider}/${selected.id}`) : failure('rein: model switch failed')
            }
            case 'effort': {
                if (args[0] === 'status') return success(`effort ${channel.reasoningEffort ?? readEffortPref() ?? '(adapter default)'}`)
                const options = await channel.listEfforts()
                const selected = await this.choose('reasoning effort', options.efforts, args[0] ?? '', item => `${item.id} · ${item.name}`, item => item.id)
                if (selected === undefined) return success()
                return await channel.setEffort(selected.id) ? success(`effort ${selected.id}`) : failure(`rein: effort ${selected.id} is unavailable`)
            }
            case 'lang': {
                if (args[0] === 'status') return success(`lang ${getLang()}`)
                const lang = args[0] ?? (await this.choose('language', ['zh', 'en'] as const, '', item => item, item => item))
                if (lang === undefined) return success()
                if (!isLang(lang)) return failure(`rein: unknown language ${lang}`)
                setLang(lang)
                return writeLangPref(lang) ? success(`lang ${lang}`) : failure(`rein: language preference could not be saved`)
            }
            case 'theme': {
                if (args[0] === 'status') return success(`theme ${this.themeName}`)
                const themes = [...THEME_NAMES, AUTO_THEME_NAME, ...listCustomThemes().map(item => item.name)]
                const selected = await this.choose('theme', themes, args[0] ?? '', item => item === this.themeName ? `${item} (current)` : item, item => item)
                if (selected === undefined) return success()
                this.themeName = selected
                setActiveThemeName(selected)
                return writeThemePref(selected) ? success(`theme ${selected}`) : failure('rein: theme preference could not be saved')
            }
            case 'color': {
                if (args[0] === 'status') return success(`color ${channel.sessionColor || '(default)'}`)
                const color = args[0] === 'reset' ? '' : args[0] ?? (await this.choose('session color', SESSION_COLOR_NAMES, '', item => item, item => item))
                if (color === undefined) return success()
                if (color !== '' && !SESSION_COLOR_NAMES.includes(color as never)) return failure(`rein: unknown color ${color}`)
                channel.setSessionColor(color)
                return success(`color ${color || '(default)'}`)
            }
            case 'thinking': {
                if (args[0] === 'on') this.thinkingVisible = true
                else if (args[0] === 'off') this.thinkingVisible = false
                else if (args[0] !== 'status') this.thinkingVisible = !this.thinkingVisible
                return success(`thinking ${this.thinkingVisible ? 'on' : 'off'}`)
            }
            case 'balance': {
                const result = await channel.balanceInfo()
                if (!result.ok) return failure(`rein: balance unavailable (${result.reason})`)
                return success([
                    `available ${result.isAvailable ? 'yes' : 'no'}`,
                    ...result.balances.map(balance => `${balance.currency}: total ${balance.total} · granted ${balance.granted} · topped up ${balance.toppedUp}`),
                ].join('\n'))
            }
            case 'login': {
                const status = await channel.describeCredential('DEEPSEEK_API_KEY')
                return success(status === undefined ? 'credentials unavailable' : status.configured ? `DEEPSEEK_API_KEY configured (${status.source ?? 'stored'})` : 'DEEPSEEK_API_KEY not configured')
            }
            case 'logout': {
                const credentials = this.ctx.get('credentials') as { unset?(ref: string): Promise<void> } | undefined
                if (credentials?.unset === undefined) return failure('rein: credential removal is unavailable')
                await credentials.unset('DEEPSEEK_API_KEY')
                return success('DEEPSEEK_API_KEY cleared')
            }
            case 'provider': {
                const host = channel.providerSetup()
                if (host === undefined) return failure('rein: provider setup is unavailable in this composition')
                const outcome = await runProviderWizard({
                    host,
                    ask: request => this.questionProvider.ask(request),
                    notify: (text, options) => channel.notify(text, options),
                    pushLocal: (title, lines) => channel.pushLocal(title, lines),
                    working: () => channel.working,
                    switchModel: (provider, model) => channel.switchModel(provider, model),
                })
                return success(`provider setup: ${outcome}`)
            }
            case 'skills': {
                const skills = await channel.listSkills()
                if (skills === undefined) return failure('rein: skills catalog is unavailable')
                if (args[0] !== undefined) {
                    const skill = skills.find(item => item.name === args[0])
                    if (skill === undefined) return failure(`rein: unknown skill ${args[0]}`)
                    if (!skill.userInvocable) return failure(`rein: skill ${args[0]} is not user-invocable`)
                    const external = channel.commandList.some(item => item.external && item.name === skill.name)
                    if (external) {
                        const result = await channel.runExternalCommand(skill.name, rawInput.slice(rawInput.indexOf(args[0]) + args[0].length))
                        return result === undefined ? failure(`rein: skill ${skill.name} could not be invoked`) : success(result)
                    }
                    return success(`invoke /${skill.name} from the next prompt`)
                }
                return success(skills.map(skill => `/${skill.name} · ${skill.description} · ${skill.source}`).join('\n') || '(no skills)')
            }
            case 'permission':
            case 'plan': {
                const external = channel.commandList.some(item => item.external && item.name === commandName)
                if (commandName === 'permission' && args[0] === 'status') {
                    return success(`permission ${channel.mode.sandbox ?? '(default)'} · approval ${channel.mode.approval ?? '(default)'}`)
                }
                if (!external) return success(commandName === 'plan' ? `plan ${channel.mode.plan === true ? 'on' : 'off'}` : `sandbox ${channel.mode.sandbox ?? '(default)'}`)
                const values = commandName === 'plan' ? ['on', 'off'] : ['read-only', 'workspace-write', 'danger-full-access']
                const argument = args[0] ?? (await this.choose(commandName, values, '', item => item, item => item))
                if (argument === undefined) return success()
                const result = await channel.runExternalCommand(commandName, ` ${argument}`)
                return result === undefined ? failure(`rein: /${commandName} is unavailable`) : success(result)
            }
            case 'add-dir':
                return success(`filesystem scope: ${channel.cwd}\nThe active dsh policy owns additional directories.`)
            case 'hooks':
                return success('hooks: no hook provider is mounted')
            case 'mcp':
                return success(channel.mcpStatus().join('\n'))
            case 'plugins':
                return success(channel.pluginsInfo(rawInput).join('\n'))
            case 'update':
                return success('update: use the package manager to update @processmission/rein, then run rein again')
            case 'reload': {
                const plan = planReload({
                    themePref: readThemePref(),
                    currentTheme: this.themeName,
                    langPref: readLangPref(),
                    currentLang: getLang(),
                    langOverriddenBySettings: false,
                    configuredLang: undefined,
                    configuredPreset: channel.configuredPreset,
                    presetPref: readPresetPref(),
                    currentPreset: channel.agentPreset,
                    modelPref: readModelPref(),
                    currentModel: { provider: channel.provider, model: channel.model },
                    configuredModel: { provider: channel.configuredProvider, model: channel.configuredModel },
                    configuredActivity: channel.configuredActivityFrames,
                    activityPref: readActivityFrames(),
                    currentActivity: channel.activityFrames,
                })
                for (const item of plan.apply) {
                    if (item.kind === 'theme') {
                        this.themeName = item.to
                        setActiveThemeName(item.to)
                    } else if (item.kind === 'lang') {
                        setLang(item.to as 'zh' | 'en')
                    } else if (item.kind === 'preset') {
                        await channel.switchPreset(item.to)
                    } else if (item.kind === 'model' && item.route !== undefined) {
                        await channel.switchModel(item.route.provider, item.route.model)
                    } else if (item.kind === 'activity') {
                        channel.setActivityFrames(item.to)
                    }
                }
                return success([
                    ...plan.apply.map(item => `applied ${item.kind}: ${item.from} → ${item.to}`),
                    ...plan.unchanged.map(kind => `unchanged ${kind}`),
                    ...plan.skipped.map(item => `skipped ${item.kind}: ${item.reason}`),
                ].join('\n') || 'reload: no changes')
            }
            case 'restart':
                return success(`restart: run rein --resume ${channel.agentId} in a new process`)
            case 'vim':
                this.vimMode = !this.vimMode
                return success(`vim mode ${this.vimMode ? 'on' : 'off'} (readline editing remains active)`)
            case 'terminal-setup':
                return success('terminal: use a UTF-8 TTY; readline provides persistent history, editing, and formatted Tab completion')
            case 'workspace': {
                const subcommand = args[0]?.toLowerCase()
                const input = args.slice(1).join(' ')
                if (subcommand === 'rename') {
                    const title = input || await this.promptTitle()
                    return title === '' ? success() : await channel.renameWorkspace(title) ? success(`workspace renamed: ${title}`) : failure('rein: workspace rename failed')
                }
                if (subcommand === 'open') {
                    const target = await channel.resolveWorkspace(input)
                    return target === undefined ? failure(`rein: workspace target not found: ${input}`) : await channel.switchWorkspace(target) ? success(`workspace ${target.label}`) : failure('rein: workspace switch failed')
                }
                if (subcommand !== undefined && subcommand !== 'resume') {
                    const command = channel.workspaceCommands().find(item => item.name === subcommand || item.aliases?.includes(subcommand))
                    if (command !== undefined) return await this.workspaceResult(await channel.runWorkspaceCommand(command.name, input))
                    return failure(`rein: unknown workspace command ${subcommand}`)
                }
                const targets = await channel.listWorkspaces()
                const selected = await this.choose('workspace', targets, subcommand === 'resume' ? input : '', item => `${item.label} · ${item.uri}`, item => item.uri)
                return selected === undefined ? success() : await channel.switchWorkspace(selected) ? success(`workspace ${selected.label}`) : failure('rein: workspace switch failed')
            }
            case 'tips': {
                const tip = pickRandomTip()
                return success(`${tip.en}\n\n${TIPS.map(item => `- ${item.en}`).join('\n')}`)
            }
            case 'connect':
                return success('connect: no remote workspace provider is mounted')
            case 'deepseek':
                return success('rein')
            case 'exit':
            case 'quit':
            case 'q':
                this.stop()
                return success()
            default:
                return failure(`rein: unsupported local command /${commandName}`)
        }
    }

    private async runPrompt(line: string): Promise<void> {
        const channel = this.current
        const agent = channel.agent
        const firstSeq = channel.traceEvents().at(-1)?.seq ?? -1
        const presenter = createPresenter(this.term, { stream: true })
        const dispose = agent.ctx.on('session/event', (session, event) => {
            if (session === agent.session) presenter.event(event)
        })
        try {
            channel.submit(line)
            await channel.whenIdle()
            for (const event of channel.traceEvents()) {
                if (event.seq <= firstSeq || event.type !== 'turn/end') continue
                if (event.data.reason.kind !== 'completed') {
                    this.exitCode = event.data.reason.kind === 'aborted' ? 130 : 1
                }
            }
        } catch (error) {
            this.exitCode = 1
            this.term.err(`rein: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
            presenter.end()
            dispose()
        }
    }

    async handleLine(line: string): Promise<void> {
        const trimmed = line.trim()
        if (trimmed === '') return
        if (trimmed === '/') {
            const result = await this.executeLocal('help', '')
            if (result.kind === 'error') this.term.err(`rein: ${result.text}`)
            return
        }
        const channel = this.current
        const parsed = parseCommandName(trimmed)
        if (parsed !== undefined) {
            // These two commands are registered by dsh providers, but their
            // empty/status forms are UI flows in the source TUI. Let the REPL
            // translate those forms before handing argument-bearing calls to
            // the official command runtime.
            if (parsed.name === 'permission' || parsed.name === 'plan') {
                const result = await this.executeLocal(parsed.name, parsed.rawInput)
                if (result.kind === 'success') {
                    if (result.text !== undefined && result.text !== '') this.term.out(result.text)
                } else {
                    this.exitCode = 1
                    this.term.err(`rein: ${result.text}`)
                }
                return
            }
            const execution = await this.ctx.commands.execute(channel.agent, trimmed, [], new AbortController().signal)
            if (execution !== undefined) {
                if (execution.result.kind === 'success') {
                    if (execution.result.text !== undefined && execution.result.text !== '') this.term.out(execution.result.text)
                } else {
                    this.exitCode = 1
                    this.term.err(`rein: ${execution.result.text}`)
                }
                return
            }
            const external = channel.commandList.find(command => command.external && command.name === parsed.name)
            if (external !== undefined) {
                const result = await channel.runExternalCommand(parsed.name, parsed.rawInput)
                if (result !== undefined && result !== '') this.term.out(result)
                return
            }
            this.exitCode = 1
            this.term.err(`rein: unknown command /${parsed.name} — try /help`)
            return
        }
        if (trimmed.startsWith('/')) {
            this.exitCode = 1
            this.term.err(`rein: invalid command ${trimmed} — try /help`)
            return
        }
        await this.runPrompt(line)
    }

    async run(options: ReplOptions): Promise<number> {
        const selection = selectModelPreset(this.ctx, { model: options.model ?? this.modelOverride, preset: options.preset ?? this.presetOverride })
        let live: LiveAgent
        try {
            live = options.resume === undefined || options.resume === null
                ? await createLiveAgent(this.ctx, selection)
                : await resumeLiveAgent(this.ctx, options.resume, selection, options.preset, options.model !== undefined && options.model !== null)
            this.channel = createChannel(this.ctx, live.handle.agent, {
                model: live.selection.model,
                provider: live.selection.provider,
                cwd: live.handle.agent.session.header.cwd ?? (this.ctx.get('reinRuntime') as ReinRuntime).cwd,
                agentPreset: live.selection.presetId,
                configuredModel: options.model ?? undefined,
                configuredProvider: undefined,
                handle: live.handle,
            })
            const runtime = this.ctx.get('reinRuntime') as ReinRuntime
            this.promptHistory = new PromptHistoryStore(runtime.home)
            const loadedHistory = this.promptHistory.load(this.channel.cwd)
            this.term.setHistory(loadedHistory.entries)
            if (loadedHistory.warning !== undefined) {
                this.historyWarningShown = true
                this.term.err(`rein: prompt history: ${loadedHistory.warning}`)
            }
            activeController = this
            this.unsubscribeChannel = this.channel.subscribe(() => this.outputChannelChanges())
            this.term.setCompleter((line) => this.complete(line))
            this.term.setEscapeHandler(() => {
                if (this.channel?.working === true) this.channel.cancel()
            })
            this.term.out(`${options.resume === undefined || options.resume === null ? 'session' : 'resumed'} ${this.channel.agentId} · model ${this.channel.provider}/${this.channel.model} · preset ${this.channel.agentPreset ?? '(default)'} · /help for commands`)
            this.syncTerminalTitle()
            this.outputChannelChanges()
        } catch (error) {
            this.exitCode = 1
            this.term.err(`rein: ${error instanceof Error ? error.message : String(error)}`)
            this.term.close()
            return this.exitCode
        }

        const interactive = this.term.interactive
        const onSigint = (): void => {
            const channel = this.channel
            if (channel !== undefined && channel.working) {
                channel.cancel()
                return
            }
            this.exited = true
            this.term.interrupt()
        }
        process.on('SIGINT', onSigint)
        const continuation: string[] = []
        try {
            while (!this.exited) {
                let line: string
                try {
                    line = await this.term.question(interactive ? continuation.length === 0 ? '❯ ' : '… ' : '')
                } catch {
                    break
                }
                if (line.endsWith('\\')) {
                    continuation.push(line.slice(0, -1))
                    continue
                }
                const input = continuation.length === 0 ? line : [...continuation, line].join('\n')
                continuation.length = 0
                if (input.trim() === '') continue
                this.recordAcceptedInput(input)
                await this.handleLine(input)
            }
        } finally {
            process.removeListener('SIGINT', onSigint)
            this.term.setCompleter(undefined)
            this.term.setEscapeHandler(undefined)
            this.term.setTitle()
            this.unsubscribeChannel?.()
            this.unsubscribeChannel = undefined
            const channel = this.channel
            this.channel = undefined
            this.promptHistory = undefined
            activeController = undefined
            this.term.close()
            await channel?.dispose().catch(error => this.term.err(`rein: cleanup failed: ${String(error)}`))
        }
        return this.exitCode
    }
}

function commandDefinition(commandName: string, description: string): CommandDefinition {
    return {
        name: commandName,
        description,
        handler: async (_invocation: CommandInvocation) => activeController === undefined
            ? failure('rein: this REPL is not active')
            : await activeController.executeLocal(commandName, _invocation.rawInput),
    }
}

const COMMANDS: readonly CommandDefinition[] = [
    ...LOCAL_COMMANDS.map(command => commandDefinition(command.name, command.description)),
    ...HIDDEN_COMMANDS.map(command => commandDefinition(command.name, command.description)),
]

/** Mount the endpoint REPL over dsh's command, question, and approval seams. */
export function apply(ctx: Context): void {
    const disposers = COMMANDS.map(command => ctx.commands.register(command))
    const term = ctx.get('reinTerminal') as ReinTerminal | undefined
    const questionService = ctx.get('userQuestions') as { registerProvider(provider: { ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> }): () => void } | undefined
    let unregisterQuestions: (() => void) | undefined
    if (term !== undefined && questionService !== undefined) {
        const questions = new TextQuestionProvider(term)
        unregisterQuestions = questionService.registerProvider({ ask: request => questions.ask(request) })
    }
    if (term !== undefined) {
        ctx.on('approval/request', (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>): Promise<ApprovalOutcome> => {
            if (activeController !== undefined && !activeController.ownsAgent(request.agent)) return next()
            if (request.signal?.aborted) return Promise.resolve('cancelled')
            if (term.yesMode) return Promise.resolve('allowed-once')
            return term.confirm(`\napprove ${request.toolName}: ${request.reason ?? '(no reason given)'}? (y/N) `, request.signal)
                .then(approved => approved ? 'allowed-once' : 'rejected', () => 'cancelled')
        })
    }
    ctx.provide('reinRepl', { start: (currentTerm, options) => new ReplController(ctx.root, currentTerm, options).run(options) })
    ctx.effect(() => () => {
        unregisterQuestions?.()
        for (const dispose of disposers.slice().reverse()) dispose()
    })
}

export async function startRepl(ctx: Context, term: ReinTerminal, options: ReplOptions = {}): Promise<number> {
    const runtime = ctx.get('reinRepl')
    if (runtime === undefined) throw new Error('rein: repl plugin is not mounted')
    return await runtime.start(term, options)
}
