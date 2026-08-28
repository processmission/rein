/**
 * The dsh persistent Bash tool is owner-scoped: a shared preset mount must
 * still give each Agent its own PTY and environment.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../src/boot.ts';
import { createLiveAgent, sendPrompt } from '../src/driver.ts';
import { createTerminal } from '../src/term.ts';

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
        if (afterTool) {
            yield { type: 'block-start', index: 0, blockType: 'text' };
            yield { type: 'text-delta', index: 0, text: 'done' };
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
        }
        const userMessage = reversed.find((message) => message.role === 'user' && message.source.kind === 'user');
        const prompt = userMessage?.content.find((block) => block.type === 'text');
        const text = prompt?.type === 'text' ? prompt.text : '';
        const command = text.includes('set')
            ? 'export REIN_OWNER_STATE=ok; printf set'
            : 'printf "state=$REIN_OWNER_STATE"';
        const args = JSON.stringify({ command });
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'bash', argumentsDelta: args };
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1' as never, name: 'bash', arguments: args } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
}

function lastToolOutput(live: Awaited<ReturnType<typeof createLiveAgent>>): string {
    const results = live.handle.agent.session.events.filter((event) => event.type === 'tool/result');
    const last = results.at(-1);
    if (last?.type !== 'tool/result') return '';
    const block = last.data.message.content[0];
    if (block?.type !== 'tool-result') return '';
    return block.content.filter((item) => item.type === 'text').map((item) => item.text).join('');
}

test('persistent Bash state is isolated per Agent and reset after disposal', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-cross-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-cross-work-'));
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true, isTTY: false }) });
    try {
        ctx.llm.registerAdapter(['stub'], new StubAdapter());
        const selection = { provider: 'stub', model: 'stub-model', presetId: 'minimal' };
        const agentA = await createLiveAgent(ctx, selection);
        const agentB = await createLiveAgent(ctx, selection);
        try {
            await sendPrompt(ctx, agentA, 'set');
            assert.match(lastToolOutput(agentA), /set/);

            await sendPrompt(ctx, agentB, 'check');
            assert.match(lastToolOutput(agentB), /^state=$/);

            await sendPrompt(ctx, agentB, 'set');
            await sendPrompt(ctx, agentB, 'check');
            assert.match(lastToolOutput(agentB), /state=ok/);

            await sendPrompt(ctx, agentA, 'check');
            assert.match(lastToolOutput(agentA), /state=ok/);
        } finally {
            await agentB.handle.dispose();
            await agentA.handle.dispose();
        }

        const fresh = await createLiveAgent(ctx, selection);
        try {
            await sendPrompt(ctx, fresh, 'check');
            assert.match(lastToolOutput(fresh), /^state=$/);
        } finally {
            await fresh.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
