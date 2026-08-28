import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { SessionEvent, SessionEventMap, SessionHeader } from '@deepseek-ai/dsh-session';
import { exportTrace, foldTrace, renderInlineSummary, renderTrace } from '../src/trace.ts';

const header: SessionHeader = {
    version: 0,
    id: 'rein-test' as never,
    createdAt: 1_700_000_000_000,
    cwd: '/tmp/project',
    agentPreset: 'minimal',
};

function event<K extends keyof SessionEventMap>(type: K, data: SessionEventMap[K], seq: number, time: number, extra: Partial<SessionEvent> = {}): SessionEvent {
    return { type, seq, time, data, ...extra } as SessionEvent;
}

const text = (t: string) => [{ type: 'text' as const, text: t }];

test('folds a turn with a tool call and approval', () => {
    const events: SessionEvent[] = [
        event('turn/start', { turn: 1 }, 0, 1_000),
        event('step/start', { turn: 1, step: 1 }, 1, 1_010),
        event('user/message', { id: 'm1' as never, role: 'user', content: text('please run pwd'), source: { kind: 'user' } }, 2, 1_020, { surfaceOp: 'append' }),
        event('tool/call', { turn: 1, step: 1, callId: 'c1' as never, name: 'bash', arguments: '{"command":"pwd"}' }, 3, 1_030),
        event('approval/asked', { id: 'a1' as never, toolName: 'bash', reason: 'destructive delete' }, 4, 1_040),
        event('approval/decided', { id: 'a1' as never, outcome: 'allowed-once' }, 5, 1_050),
        event('tool/result', { turn: 1, step: 1, message: { id: 'm2' as never, role: 'user', content: [{ type: 'tool-result', toolCallId: 'c1' as never, content: [], isError: false }], source: { kind: 'tool', callId: 'c1' as never } }, meta: { exitCode: 0 } }, 6, 1_060, { surfaceOp: 'append' }),
        event('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'the output is ' } }, 7, 1_070),
        event('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'here' } }, 8, 1_080),
        event('assistant/message', { turn: 1, step: 1, message: { id: 'm3' as never, role: 'assistant', content: text('the output is here'), source: { kind: 'model', provider: 'p', model: 'm' } }, usage: { inputTokens: 10, outputTokens: 4 } }, 9, 1_090, { surfaceOp: 'append', sourceEventSeqs: [7, 8] }),
        event('step/end', { turn: 1, step: 1 }, 10, 1_100),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 11, 1_110),
    ];
    const turns = foldTrace({ header, events });
    assert.equal(turns.length, 1);
    const turn = turns[0];
    assert.equal(turn.prompts[0], 'please run pwd');
    assert.equal(turn.steps.length, 1);
    const step = turn.steps[0];
    assert.equal(step.text, 'the output is here');
    assert.equal(step.toolCalls.length, 1);
    assert.match(step.toolCalls[0], /bash/);
    assert.equal(step.toolResults[0], 'exit 0');
    assert.equal(step.approvals.length, 2);
    assert.equal(step.usage?.inputTokens, 10);
    assert.equal(turn.endReason, 'completed');
});

test('markdown export contains structure', () => {
    const events: SessionEvent[] = [
        event('turn/start', { turn: 1 }, 0, 1_000),
        event('step/start', { turn: 1, step: 1 }, 1, 1_010),
        event('user/message', { id: 'm1' as never, role: 'user', content: text('hi'), source: { kind: 'user' } }, 2, 1_020, { surfaceOp: 'append' }),
        event('assistant/message', { turn: 1, step: 1, message: { id: 'm2' as never, role: 'assistant', content: text('hello'), source: { kind: 'model', provider: 'p', model: 'm' } } }, 3, 1_030, { surfaceOp: 'append' }),
        event('step/end', { turn: 1, step: 1 }, 4, 1_040),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 5, 1_050),
    ];
    const doc = renderTrace({ header, events });
    assert.match(doc, /# rein trace/);
    assert.match(doc, /rein-test/);
    assert.match(doc, /## turn 1/);
    assert.match(doc, /\*\*user\*\*: hi/);
    assert.match(doc, /hello/);
    assert.match(doc, /_ended: completed_/);
});

test('inline summary lists recent turns', () => {
    const events: SessionEvent[] = [
        event('turn/start', { turn: 7 }, 0, 1_000),
        event('step/start', { turn: 7, step: 1 }, 1, 1_010),
        event('assistant/message', { turn: 7, step: 1, message: { id: 'm1' as never, role: 'assistant', content: text('done'), source: { kind: 'model', provider: 'p', model: 'm' } } }, 2, 1_020, { surfaceOp: 'append' }),
        event('step/end', { turn: 7, step: 1 }, 3, 1_030),
        event('turn/end', { turn: 7, reason: { kind: 'completed' } }, 4, 1_040),
    ];
    const summary = renderInlineSummary({ header, events });
    assert.match(summary, /turn 7 \(completed\)/);
});

test('tool result content is preserved in the trace', () => {
    const events: SessionEvent[] = [
        event('turn/start', { turn: 1 }, 0, 1_000),
        event('step/start', { turn: 1, step: 1 }, 1, 1_010),
        event('user/message', { id: 'm1' as never, role: 'user', content: text('run it'), source: { kind: 'user' } }, 2, 1_020, { surfaceOp: 'append' }),
        event('tool/call', { turn: 1, step: 1, callId: 'c1' as never, name: 'bash', arguments: '{"command":"pwd"}' }, 3, 1_030),
        event('tool/result', { turn: 1, step: 1, message: { id: 'm2' as never, role: 'user', content: [{ type: 'tool-result', toolCallId: 'c1' as never, content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }], isError: false }], source: { kind: 'tool', callId: 'c1' as never } }, meta: { exitCode: 0 } }, 4, 1_040, { surfaceOp: 'append' }),
        event('assistant/message', { turn: 1, step: 1, message: { id: 'm3' as never, role: 'assistant', content: text('done'), source: { kind: 'model', provider: 'p', model: 'm' } } }, 5, 1_050, { surfaceOp: 'append' }),
        event('step/end', { turn: 1, step: 1 }, 6, 1_060),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 7, 1_070),
    ];
    const doc = renderTrace({ header, events });
    assert.match(doc, /SECRET_TOOL_OUTPUT/, 'tool output must appear in the exported trace');
    assert.match(doc, /exit 0/);
});

test('empty session renders placeholder', () => {
    assert.match(renderTrace({ header, events: [] }), /_no turns recorded_/);
    assert.equal(renderInlineSummary({ header, events: [] }), '(no turns recorded)');
});

test('export encodes traversal ids as one safe segment', () => {
    const dir = '/tmp/rein-trace-safe';
    rmSync(dir, { recursive: true, force: true });
    try {
        const hostile: SessionHeader = { ...header, id: '../../../x' as never };
        const path = exportTrace({ header: hostile, events: [] }, dir);
        assert.ok(path.startsWith(dir + '/'), `path escaped: ${path}`);
        assert.ok(!existsSync('/tmp/x.md'), 'the traversal id must not escape the traces root');
        assert.ok(path.endsWith('trace-.._.._.._x.md'));
        assert.ok(existsSync(path));
    } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync('/tmp/x.md', { force: true });
    }
});

test('export rejects escaping filenames', () => {
    const dir = '/tmp/rein-trace-safe';
    rmSync(dir, { recursive: true, force: true });
    try {
        assert.throws(() => exportTrace({ header, events: [] }, dir, '../evil.md'), /invalid export filename/);
        assert.throws(() => exportTrace({ header, events: [] }, dir, 'a/b.md'), /invalid export filename/);
        assert.throws(() => exportTrace({ header, events: [] }, dir, '..'), /invalid export filename/);
        assert.ok(!existsSync(join(dirname(dir), 'evil.md')));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('export writes a file', () => {
    const dir = '/tmp/rein-trace-test';
    const path = exportTrace({ header, events: [] }, dir, 'x.md');
    assert.match(path, /x\.md$/);
    assert.match(readFileSync(path, 'utf8'), /# rein trace/);
});
