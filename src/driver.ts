/**
 * Agent driver shared by `rein ask` and the REPL: model/preset selection,
 * agent creation and resume through the core registry, and the streaming
 * presenter that prints session events in the Unix one-line style.
 *
 * @module rein/driver
 */

import { randomUUID } from 'node:crypto';
import { installModelSelection, type AgentHandle, type ModelSelectionRef } from '@deepseek-ai/dsh-agent';
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import '@deepseek-ai/dsh-agent-default-model';
import { resolveSessionPreset } from '@deepseek-ai/dsh-agent-presets';
import '@deepseek-ai/dsh-session-persistence';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { Context } from '@deepseek-ai/cordis';
import type { ReinTerminal } from './term.js';
import { recordedModelRoute } from './modelRoute.js';

export interface Selection {
    readonly provider: string;
    readonly model: string;
    /** Adapter-owned reasoning effort (DESIGN.md §7): carried through the
     * agent's model selection so a configured `low`/`off`/`max` is never
     * silently dropped back to the adapter default. */
    readonly reasoningEffort?: ReasoningEffortId;
    readonly presetId: string;
}

/** Resolve model + preset for one run: flags win, then settings, then defaults. */
export function selectModelPreset(
    ctx: Context,
    options: { model?: string | null; preset?: string | null },
): Selection {
    const fallback = ctx.agentDefaultModel.currentSelection();
    const model = options.model ?? fallback.model;
    const presetId = options.preset ?? ctx.agentPresets.defaultId;
    return {
        provider: fallback.provider,
        model,
        presetId,
        ...(fallback.reasoningEffort !== undefined ? { reasoningEffort: fallback.reasoningEffort } : {}),
    };
}

export interface LiveAgent {
    readonly handle: AgentHandle;
    readonly selection: Selection;
}

/** Create a fresh agent+session composed from the selected preset. */
export async function createLiveAgent(ctx: Context, selection: Selection): Promise<LiveAgent> {
    const selectionRef: ModelSelectionRef = {
        current: { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}) },
        assembled: undefined,
    };
    const handle = await ctx.agents.create({
        sessionId: SessionId(`rein-${randomUUID()}`),
        meta: { cwd: ctx.get('reinRuntime').cwd, agentPreset: selection.presetId },
        agentOptions: { provider: selection.provider, model: selection.model },
        setup: async (agentCtx) => {
            installModelSelection(agentCtx, selectionRef);
            await ctx.agentPresets.mount(agentCtx, selection.presetId);
        },
    });
    return { handle, selection };
}

/**
 * Resume a persisted session, recomposing the preset it was created under.
 * An explicit `presetOverride` (the CLI `--preset` flag) wins for blank
 * sessions — the choice is recorded as an `agent-preset/selected` event so
 * the durable log stays honest — and is refused once the session has turn
 * history recorded under another preset.
 */
export async function resumeLiveAgent(
    ctx: Context,
    sessionId: string,
    selection: Selection,
    presetOverride?: string | null,
    routeOverride = false,
): Promise<LiveAgent> {
    const inspection = await ctx.sessionPersistence.inspect(SessionId(sessionId));
    const recorded = resolveSessionPreset({ header: inspection.meta, events: inspection.events });
    const hasTurns = inspection.events.some((event) => event.type === 'turn/start');
    if (presetOverride !== undefined && presetOverride !== null && presetOverride !== recorded && hasTurns) {
        // With turn history the override must be PROVEN equal to the recorded
        // preset. Missing metadata is not proof.
        throw new Error(`rein: cannot resume ${sessionId} under preset "${presetOverride}": the session has history recorded under "${recorded ?? 'unknown (missing preset metadata)'}"`);
    }
    const presetId = presetOverride ?? recorded ?? selection.presetId;
    const recordedRoute = recordedModelRoute(inspection.events);
    const route = routeOverride || recordedRoute === undefined ? selection : {
        ...selection,
        provider: recordedRoute.provider,
        model: recordedRoute.model,
    };
    const resolved: Selection = { ...route, presetId };
    const selectionRef: ModelSelectionRef = {
        current: { provider: resolved.provider, model: resolved.model, ...(resolved.reasoningEffort !== undefined ? { reasoningEffort: resolved.reasoningEffort } : {}) },
        assembled: undefined,
    };
    const handle = await ctx.agents.resume({
        resumeSessionId: SessionId(sessionId),
        agentOptions: { provider: resolved.provider, model: resolved.model },
        setup: async (agentCtx) => {
            installModelSelection(agentCtx, selectionRef);
            await ctx.agentPresets.mount(agentCtx, resolved.presetId);
        },
    });
    if (presetId !== recorded) {
        handle.agent.session.append('agent-preset/selected', { agentPreset: presetId });
    }
    return { handle, selection: resolved };
}

export interface PresenterOptions {
    /** Print streamed text deltas as they arrive. */
    readonly stream?: boolean;
}

export interface Presenter {
    /** Feed one session event; returns nothing (presentation only). */
    event(event: SessionEvent): void;
    /** End the stream (print a final newline when text was streamed). */
    end(): void;
}

/** Print session events in the Unix one-line style: tool calls as one summary line. */
export function createPresenter(term: ReinTerminal, options: PresenterOptions = {}): Presenter {
    let streamedText = false;
    const short = (text: string, max = 80): string => (text.length > max ? text.slice(0, max - 1) + '…' : text);
    const display = {
        event(event: SessionEvent): void {
            switch (event.type) {
                case 'assistant/chunk': {
                    const chunk = event.data.chunk;
                    if (options.stream !== false && chunk.type === 'text-delta' && chunk.text !== '') {
                        term.write(chunk.text);
                        streamedText = true;
                    }
                    break;
                }
                case 'tool/call': {
                    let argsPreview = '';
                    try {
                        const parsed = JSON.parse(event.data.arguments) as Record<string, unknown>;
                        if (typeof parsed.command === 'string') argsPreview = ` ${short(parsed.command.replace(/\s+/g, ' '))}`;
                    } catch {
                        /* arguments may be partial; no preview */
                    }
                    term.out(`\n  ⚙ ${event.data.name}${argsPreview}`);
                    break;
                }
                case 'tool/result': {
                    const meta = event.data.meta as { exitCode?: number; truncated?: boolean } | undefined;
                    if (meta !== undefined && typeof meta.exitCode === 'number') {
                        const prefix = meta.exitCode === 0 ? '✓' : '✗';
                        const extra = meta.truncated === true ? ' (output truncated)' : '';
                        term.out(`  ${prefix} exit ${meta.exitCode}${extra}`);
                    } else {
                        term.out(`  ${event.data.error !== undefined ? '✗' : '✓'} done`);
                    }
                    break;
                }
                case 'turn/end': {
                    const reason = event.data.reason;
                    if (reason.kind === 'error') {
                        term.err(`\nrein: ${reason.error.code}: ${reason.error.message}`);
                    } else if (reason.kind === 'aborted') {
                        term.out('\n  ^C');
                    } else if (reason.kind === 'max-tokens') {
                        term.out('\n  (output token limit reached)');
                    }
                    break;
                }
                case 'approval/asked': {
                    term.out(`  ? approval: ${event.data.reason ?? event.data.toolName}`);
                    break;
                }
                case 'approval/decided': {
                    term.out(`  → ${event.data.outcome}`);
                    break;
                }
                default:
                    break;
            }
        },
        end(): void {
            if (streamedText) term.write('\n');
        },
    };
    return display;
}

/** Build a user message from prompt text. */
export function userPrompt(text: string) {
    return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
}

/** Send one prompt and await quiescence; flushes the durable log afterwards. */
export async function sendPrompt(ctx: Context, agent: LiveAgent, prompt: string): Promise<void> {
    agent.handle.agent.followup(userPrompt(prompt));
    await agent.handle.agent.whenIdle();
    await ctx.sessions.flush(agent.handle.agent.session);
}

/**
 * One-shot ask runner with the SIGINT-to-agent cancellation seam: Ctrl-C
 * during a turn cancels through `agent.cancel()` and lets dsh settle and clean
 * up the owned shell/PTY resource before disposal runs; the handler
 * is removed on teardown. Returns the process exit code: 0 completed, 130
 * user-cancelled, 1 otherwise failed.
 */
export async function runAsk(
    ctx: Context,
    term: ReinTerminal,
    prompt: string,
    args: { model: string | null; preset: string | null; resume: string | null },
): Promise<number> {
    const selection = selectModelPreset(ctx, args);
    const live = args.resume !== null
        ? await resumeLiveAgent(ctx, args.resume, selection, args.preset, args.model !== null)
        : await createLiveAgent(ctx, selection);
    const presenter = createPresenter(term, { stream: true });
    const dispose = live.handle.agent.ctx.on('session/event', (_session, event) => {
        if (_session.id === live.handle.agent.id) presenter.event(event);
    });
    let cancelled = false;
    const onSigint = (): void => {
        if (live.handle.agent.status === 'running') {
            live.handle.agent.cancel({ kind: 'user' });
        } else {
            cancelled = true;
        }
    };
    process.on('SIGINT', onSigint);
    const firstSeq = live.handle.agent.session.seq;
    let exitCode = 0;
    try {
        await sendPrompt(ctx, live, prompt);
        for (const event of live.handle.agent.session.events) {
            if (event.seq < firstSeq) continue;
            if (event.type === 'turn/end' && event.data.reason.kind !== 'completed') {
                exitCode = event.data.reason.kind === 'aborted' ? 130 : 1;
            }
        }
        if (cancelled) exitCode = 130;
    } finally {
        process.removeListener('SIGINT', onSigint);
        presenter.end();
        dispose();
        await ctx.sessions.flush(live.handle.agent.session).catch(() => {});
        await live.handle.dispose();
    }
    return exitCode;
}
