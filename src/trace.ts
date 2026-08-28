/**
 * `/trace`: render session diagnostics from the append-only event log.
 *
 * The renderer is pure — it takes a session header plus the event list, so
 * tests feed synthetic events and the REPL feeds live sessions. Export writes
 * Markdown to the traces directory; the no-argument form prints the most
 * recent turns inline.
 *
 * @module rein/trace
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';

export interface TraceInput {
    readonly header: SessionHeader;
    readonly events: readonly SessionEvent[];
}

interface TraceStep {
    turn: number;
    step: number;
    toolCalls: string[];
    toolResults: string[];
    toolOutputs: string[];
    approvals: string[];
    text: string;
    usage?: { inputTokens?: number; outputTokens?: number };
    startedAt: number;
    endedAt: number;
}

/** Per-result content budget for the trace document. */
const MAX_TOOL_OUTPUT_CHARS = 4000;

interface TraceTurn {
    turn: number;
    prompts: string[];
    steps: TraceStep[];
    endReason: string;
}

/** Fold an event log into turns and steps. */
export function foldTrace(input: TraceInput): TraceTurn[] {
    const turns: TraceTurn[] = [];
    let turn: TraceTurn | null = null;
    let step: TraceStep | null = null;
    for (const event of input.events) {
        switch (event.type) {
            case 'turn/start': {
                turn = { turn: event.data.turn, prompts: [], steps: [], endReason: '?' };
                turns.push(turn);
                break;
            }
            case 'step/start': {
                if (turn) {
                    step = {
                        turn: turn.turn,
                        step: event.data.step,
                        toolCalls: [],
                        toolResults: [],
                        toolOutputs: [],
                        approvals: [],
                        text: '',
                        startedAt: event.time,
                        endedAt: event.time,
                    };
                    turn.steps.push(step);
                }
                break;
            }
            case 'user/message': {
                turn?.prompts.push(event.data.content.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join(''));
                break;
            }
            case 'assistant/chunk': {
                const chunk = event.data.chunk;
                if (step && chunk.type === 'text-delta') step.text += chunk.text;
                break;
            }
            case 'assistant/message': {
                if (step) {
                    const joined = event.data.message.content
                        .map((b) => (b.type === 'text' ? b.text : b.type === 'reasoning' ? '' : `[${b.type}]`))
                        .filter((t) => t !== '')
                        .join('');
                    if (joined !== '') step.text = joined;
                    if (event.data.usage !== undefined) {
                        step.usage = { inputTokens: event.data.usage.inputTokens, outputTokens: event.data.usage.outputTokens };
                    }
                }
                break;
            }
            case 'tool/call': {
                step?.toolCalls.push(`${event.data.name} ${truncate(event.data.arguments.replace(/\s+/g, ' '), 200)}`);
                break;
            }
            case 'tool/result': {
                const meta = event.data.meta as { exitCode?: number } | undefined;
                const status = event.data.error !== undefined ? 'error' : meta !== undefined && typeof meta.exitCode === 'number' ? `exit ${meta.exitCode}` : 'ok';
                const output = event.data.message.content
                    .flatMap((block) => (block.type === 'tool-result' ? block.content : []))
                    .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
                    .join('');
                step?.toolResults.push(status);
                step?.toolOutputs.push(output);
                break;
            }
            case 'approval/asked': {
                step?.approvals.push(`asked ${event.data.toolName}: ${event.data.reason ?? ''}`);
                break;
            }
            case 'approval/decided': {
                step?.approvals.push(`→ ${event.data.outcome}`);
                break;
            }
            case 'step/end': {
                if (step) step.endedAt = event.time;
                step = null;
                break;
            }
            case 'turn/end': {
                if (turn) turn.endReason = event.data.reason.kind;
                turn = null;
                break;
            }
            default:
                break;
        }
    }
    return turns;
}

function truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function minutes(ms: number): string {
    return (ms / 1000).toFixed(1) + 's';
}

/** Render the complete Markdown diagnostic document. */
export function renderTrace(input: TraceInput): string {
    const lines: string[] = [];
    lines.push('# rein trace');
    lines.push('');
    lines.push(`- session: \`${input.header.id}\``);
    lines.push(`- created: ${new Date(input.header.createdAt).toISOString()}`);
    if (input.header.cwd) lines.push(`- cwd: \`${input.header.cwd}\``);
    if (input.header.agentPreset) lines.push(`- preset: \`${input.header.agentPreset}\``);
    lines.push('');
    const turns = foldTrace(input);
    if (turns.length === 0) {
        lines.push('_no turns recorded_');
        lines.push('');
    }
    for (const turn of turns) {
        lines.push(`## turn ${turn.turn}`);
        lines.push('');
        for (const prompt of turn.prompts) {
            lines.push(`**user**: ${prompt}`);
            lines.push('');
        }
        for (const step of turn.steps) {
            lines.push(`### step ${step.step} (${minutes(step.endedAt - step.startedAt)})`);
            lines.push('');
            if (step.text !== '') {
                lines.push('```');
                lines.push(step.text);
                lines.push('```');
                lines.push('');
            }
            if (step.toolCalls.length > 0) {
                lines.push('tools:');
                for (let i = 0; i < step.toolCalls.length; i++) {
                    lines.push(`- \`${step.toolCalls[i]}\` → ${step.toolResults[i] ?? '?'}`);
                    const output = step.toolOutputs[i] ?? '';
                    if (output !== '') {
                        const bounded = output.length > MAX_TOOL_OUTPUT_CHARS ? output.slice(0, MAX_TOOL_OUTPUT_CHARS) + '\n…[truncated]' : output;
                        for (const line of bounded.split('\n')) {
                            lines.push('  ' + line);
                        }
                    }
                }
                lines.push('');
            }
            if (step.approvals.length > 0) {
                lines.push('approvals:');
                for (const approval of step.approvals) lines.push(`- ${approval}`);
                lines.push('');
            }
            if (step.usage !== undefined) {
                lines.push(`usage: ${step.usage.inputTokens ?? '?'} in / ${step.usage.outputTokens ?? '?'} out`);
                lines.push('');
            }
        }
        lines.push(`_ended: ${turn.endReason}_`);
        lines.push('');
    }
    return lines.join('\n');
}

/** Recent-turns inline summary for the no-argument `/trace`. */
export function renderInlineSummary(input: TraceInput, maxTurns = 3): string {
    const turns = foldTrace(input).slice(-maxTurns);
    const lines: string[] = [];
    if (turns.length === 0) return '(no turns recorded)';
    for (const turn of turns) {
        lines.push(`turn ${turn.turn} (${turn.endReason})`);
        for (const step of turn.steps) {
            const usage = step.usage !== undefined ? ` · ${step.usage.inputTokens ?? '?'} in/${step.usage.outputTokens ?? '?'} out` : '';
            lines.push(`  step ${step.step} ${minutes(step.endedAt - step.startedAt)}${usage}`);
            for (const call of step.toolCalls) lines.push(`    ⚙ ${truncate(call, 90)}`);
        }
    }
    return lines.join('\n');
}

/** Map a value to one safe path segment (never a separator or traversal). */
function safeSegment(value: string): string {
    const sanitized = value.replace(/[^A-Za-z0-9._-]/g, '_');
    return sanitized === '' ? '_' : sanitized;
}

/**
 * Write the Markdown document into `tracesDir` and return the file path.
 * The session id is encoded as one safe segment (`trace-<sanitized>.md`) and
 * an optional filename must itself be a single safe segment — containment in
 * the configured trace root is enforced before writing.
 */
export function exportTrace(input: TraceInput, tracesDir: string, filename?: string): string {
    mkdirSync(tracesDir, { recursive: true });
    const root = resolve(tracesDir);
    let name: string;
    if (filename !== undefined) {
        const trimmed = filename.trim();
        if (trimmed === '' || trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\u0000')) {
            throw new Error(`trace: invalid export filename ${JSON.stringify(filename)}`);
        }
        name = safeSegment(trimmed);
    } else {
        name = `trace-${safeSegment(String(input.header.id))}.md`;
    }
    const path = resolve(join(root, name));
    if (!path.startsWith(root + sep) || path === root) {
        throw new Error(`trace: export path escapes the traces directory: ${path}`);
    }
    writeFileSync(path, renderTrace(input), 'utf8');
    return path;
}
