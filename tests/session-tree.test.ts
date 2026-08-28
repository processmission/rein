import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent, SessionEventMap } from '@deepseek-ai/dsh-session';
import {
    coalesceReplayEvents,
    forkTarget,
    liveTailWindow,
    rewindTarget,
    turnUserText,
} from '../src/dsh-adapter/sessionTree.ts';

function event<K extends keyof SessionEventMap>(
    type: K,
    data: SessionEventMap[K],
    seq: number,
    time = 1_000 + seq,
    extra: Partial<SessionEvent> = {},
): SessionEvent {
    return { type, data, seq, time, ...extra } as SessionEvent;
}

const text = (value: string) => [{ type: 'text' as const, text: value }];

function conversationEvents(): SessionEvent[] {
    return [
        event('turn/start', { turn: 1 }, 0),
        event('step/start', { turn: 1, step: 1 }, 1),
        event(
            'user/message',
            {
                id: 'user-1' as never,
                role: 'user',
                content: text('run the tests'),
                source: { kind: 'user' },
            },
            2,
            1_002,
            { surfaceOp: 'append' },
        ),
        event(
            'tool/call',
            { turn: 1, step: 1, callId: 'call-1' as never, name: 'bash', arguments: '{"command":"pnpm test"}' },
            3,
        ),
        event(
            'tool/result',
            {
                turn: 1,
                step: 1,
                message: {
                    id: 'tool-1' as never,
                    role: 'user',
                    content: [{ type: 'tool-result', toolCallId: 'call-1' as never, content: [], isError: false }],
                    source: { kind: 'tool', callId: 'call-1' as never },
                },
            },
            4,
            1_004,
            { surfaceOp: 'append' },
        ),
        event(
            'assistant/message',
            {
                turn: 1,
                step: 1,
                message: {
                    id: 'assistant-1' as never,
                    role: 'assistant',
                    content: text('tests passed'),
                    source: { kind: 'model', provider: 'stub', model: 'stub-model' },
                },
            },
            5,
            1_005,
            { surfaceOp: 'append' },
        ),
        event('step/end', { turn: 1, step: 1 }, 6),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 7),
    ];
}

test('rewind drops a user turn while fork keeps the selected prompt', () => {
    const events = conversationEvents();

    const rewind = rewindTarget(events, 2);
    assert.equal(rewind.boundary, -1);
    assert.equal(turnUserText(events, 2), 'run the tests');

    const fork = forkTarget(events, 2);
    assert.deepEqual(fork, { boundary: 2, closeTurn: 1 });
});

test('rewinding a tool entry keeps the completed step and closes the forked turn', () => {
    const target = rewindTarget(conversationEvents(), 3);
    assert.deepEqual(target, { boundary: 6, closeTurn: 1 });
});

test('replay chunk coalescing and tail windows preserve safe event boundaries', () => {
    const chunks = [
        event('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'hello ' } }, 0),
        event('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'world' } }, 1),
        event('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'reasoning-delta', index: 0, text: 'thinking' } }, 2),
        event('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '!' } }, 3),
    ];
    const coalesced = coalesceReplayEvents(chunks);
    assert.deepEqual(
        coalesced.map(item => item.type === 'assistant/chunk' && 'text' in item.data.chunk ? item.data.chunk.text : ''),
        ['hello world', 'thinking', '!'],
    );
    assert.deepEqual(coalesced.map(item => item.seq), [0, 2, 3]);

    const twoTurns = [
        event('turn/start', { turn: 1 }, 0),
        event('step/start', { turn: 1, step: 1 }, 1),
        event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 2),
        event('turn/start', { turn: 2 }, 3),
        event('step/start', { turn: 2, step: 1 }, 4),
        event('turn/end', { turn: 2, reason: { kind: 'completed' } }, 5),
    ];
    assert.deepEqual(liveTailWindow(twoTurns, 3).map(item => item.seq), [3, 4, 5]);
});
