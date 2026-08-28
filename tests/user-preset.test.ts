/**
 * Copied user preset: copying the shipped `minimal` preset into
 * the user root must produce a mountable, runnable composition. Rows resolve
 * through the installed dsh package tree, so a copy anywhere under
 * `~/.rein/.agent-presets` references the same plugin modules as the builtin.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
        const toolResult = reversed[0]?.role === 'user' && reversed[0].content.some((b) => b.type === 'tool-result');
        if (toolResult) {
            yield { type: 'block-start', index: 0, blockType: 'text' };
            yield { type: 'text-delta', index: 0, text: 'copied preset works' };
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'copied preset works' } };
            yield { type: 'finish', reason: { kind: 'stop' } };
        } else {
            yield { type: 'block-start', index: 0, blockType: 'tool-call' };
            yield { type: 'tool-call-delta', index: 0, id: 'call-pwd' as never, name: 'bash', argumentsDelta: '{"command":"pwd"}' };
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-pwd' as never, name: 'bash', arguments: '{"command":"pwd"}' } };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
        }
    }
}

const home = mkdtempSync(join(tmpdir(), 'rein-preset-home-'));
const work = mkdtempSync(join(tmpdir(), 'rein-preset-work-'));

test('copying minimal produces a mountable, runnable user preset', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        await ctx.agentPresets.copy('minimal', 'copied');
        const presets = await ctx.agentPresets.list();
        const ids = presets.map((p) => `${p.id}:${p.trust}`);
        assert.ok(ids.includes('minimal:system'));
        assert.ok(ids.includes('copied:user'), `copied preset missing: ${ids.join(', ')}`);
        // The copy lives under the user root as its own directory.
        assert.ok(existsSync(join(home, '.agent-presets', 'copied', 'agent.cordis.yml')));

        ctx.llm.registerAdapter(['stub'], new StubAdapter());
        const live = await createLiveAgent(ctx, { provider: 'stub', model: 'stub-model', presetId: 'copied' });
        try {
            assert.equal(live.handle.agent.session.header.agentPreset, 'copied');
            await sendPrompt(ctx, live, 'run pwd through the copied preset');
            const events = live.handle.agent.session.events;
            const calls = events.filter((e) => e.type === 'tool/call');
            assert.equal(calls.length, 1);
            assert.equal(calls[0].type === 'tool/call' ? calls[0].data.name : '?', 'bash');
            const results = events.filter((e) => e.type === 'tool/result');
            assert.equal(results.length, 1);
            const result = results[0];
            assert.equal(result.type === 'tool/result' ? result.data.error : 'unexpected', undefined);
            const block = result.type === 'tool/result' ? result.data.message.content[0] : undefined;
            const output = block?.type === 'tool-result' ? block.content.filter((item) => item.type === 'text').map((item) => item.text).join('') : '';
            assert.ok(output.includes(work));
            const turnEnds = events.filter((e) => e.type === 'turn/end');
            assert.ok(turnEnds.length > 0 && turnEnds.every((e) => e.type === 'turn/end' && e.data.reason.kind === 'completed'));
        } finally {
            await live.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
    }
});

test('preset authoring keeps dsh user presets under the relocated global home', async () => {
    const projectHome = mkdtempSync(join(tmpdir(), 'rein-project-preset-home-'));
    const projectWork = mkdtempSync(join(tmpdir(), 'rein-project-preset-work-'));
    const projectRoot = join(projectWork, '.rein');
    mkdirSync(projectRoot, { recursive: true });
    const ctx = await bootRein({ cwd: projectWork, home: projectHome, terminal: createTerminal({ yes: true }) });
    try {
        await ctx.agentPresets.copy('minimal', 'project-copy');
        assert.ok(existsSync(join(projectHome, '.agent-presets', 'project-copy', 'agent.cordis.yml')));
        assert.ok(!existsSync(join(projectRoot, '.agent-presets', 'project-copy')));
        const copied = await ctx.agentPresets.resolve('project-copy');
        assert.equal(copied.path, join(projectHome, '.agent-presets', 'project-copy', 'agent.cordis.yml'));
    } finally {
        await ctx.fiber.dispose();
        rmSync(projectHome, { recursive: true, force: true });
        rmSync(projectWork, { recursive: true, force: true });
    }
});

test.after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
});
