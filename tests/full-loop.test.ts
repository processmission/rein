/**
 * Common endpoint loop over the official dsh persistent Bash, session, and
 * event-stream seams. The adapter is stubbed so this test never needs a
 * network credential.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../src/boot.ts';
import { createLiveAgent, createPresenter, sendPrompt } from '../src/driver.ts';
import { renderTrace } from '../src/trace.ts';
import { createTerminal, type ReinTerminal } from '../src/term.ts';

class StubAdapter extends LlmAdapter {
    override providerInfo(provider: string): LlmProviderInfo {
        return { id: provider, name: 'stub' };
    }

    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } });
    }

    override listModels(): Promise<never[]> {
        return Promise.resolve([]);
    }

    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        const reversed = [...options.messages].reverse();
        const afterTool = reversed[0]?.role === 'user' && reversed[0].content.some((block) => block.type === 'tool-result');
        const text = (value: string): StreamChunk[] => [
            { type: 'block-start', index: 0, blockType: 'text' },
            { type: 'text-delta', index: 0, text: value },
            { type: 'block-end', index: 0, block: { type: 'text', text: value } },
            { type: 'finish', reason: { kind: 'stop' } },
        ];
        if (afterTool) {
            yield* text('command completed');
            return;
        }
        const userMessage = reversed.find((message) => message.role === 'user' && message.source.kind === 'user');
        const prompt = userMessage?.content.find((block) => block.type === 'text');
        const command = prompt?.type === 'text' && prompt.text.includes('set')
            ? 'export REIN_LOOP_STATE=ok; printf state-set'
            : 'printf "state=$REIN_LOOP_STATE"';
        const args = JSON.stringify({ command });
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'bash', argumentsDelta: args };
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1' as never, name: 'bash', arguments: args } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
}

function resultText(event: { type: 'tool/result'; data: { message: { content: readonly { type: string; content?: readonly { type: string; text?: string }[] }[] } } }): string {
    const block = event.data.message.content[0];
    if (block?.type !== 'tool-result') return '';
    return block.content?.filter((item) => item.type === 'text').map((item) => item.text ?? '').join('') ?? '';
}

test('common endpoint loop uses dsh persistent Bash, persistence, and trace', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-loop-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-loop-work-'));
    const captured: string[] = [];
    const term: ReinTerminal = {
        ...createTerminal({ yes: false, isTTY: false }),
        out(line: string): void {
            captured.push(line);
        },
    };
    const ctx = await bootRein({ cwd: work, home, terminal: term });
    try {
        ctx.llm.registerAdapter(['stub'], new StubAdapter());
        const live = await createLiveAgent(ctx, { provider: 'stub', model: 'stub-model', presetId: 'minimal' });
        const presenter = createPresenter(term, { stream: true });
        const dispose = live.handle.agent.ctx.on('session/event', (_session, event) => {
            if (_session.id === live.handle.agent.id) presenter.event(event);
        });
        try {
            await sendPrompt(ctx, live, 'set state');
            await sendPrompt(ctx, live, 'read state');
        } finally {
            presenter.end();
            dispose();
        }

        const events = live.handle.agent.session.events;
        const toolCalls = events.filter((event) => event.type === 'tool/call');
        const toolResults = events.filter((event) => event.type === 'tool/result');
        assert.deepEqual(toolCalls.map((event) => event.type === 'tool/call' ? event.data.name : ''), ['bash', 'bash']);
        assert.equal(toolResults.length, 2);
        assert.match(resultText(toolResults[0] as never), /state-set/);
        assert.match(resultText(toolResults[1] as never), /state=ok/);
        assert.ok(toolResults.every((event) => event.type === 'tool/result' && event.data.error === undefined));
        const turnEnds = events.filter((event) => event.type === 'turn/end');
        assert.equal(turnEnds.length, 2);
        assert.ok(turnEnds.every((event) => event.type === 'turn/end' && event.data.reason.kind === 'completed'));
        assert.ok(captured.some((line) => line.includes('⚙ bash')));

        const session = live.handle.agent.session;
        await ctx.sessions.flush(session);
        const id = String(session.id);
        await live.handle.dispose();
        assert.ok((await ctx.sessionPersistence.list()).some((header) => String(header.id) === id));
        const trace = renderTrace({ header: session.header, events });
        assert.match(trace, /bash/);
        assert.match(trace, /state=ok/);
    } finally {
        await ctx.fiber.dispose();
        term.close();
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
