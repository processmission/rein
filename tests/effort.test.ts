/**
 * Reasoning-effort seam (DESIGN.md §7): the configured
 * `agent-default-model.reasoningEffort` must reach the model request — the
 * selection interface must not truncate the upstream contract.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, ReasoningEffortId, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../src/boot.ts';
import { createLiveAgent, selectModelPreset, sendPrompt } from '../src/driver.ts';
import { createTerminal } from '../src/term.ts';

test('a configured reasoningEffort survives into the model request', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-effort-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-effort-work-'));
    writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n  reasoningEffort: low\n');
    const seen: Array<string | undefined> = [];
    class StubAdapter extends LlmAdapter {
        override providerInfo(provider: string): LlmProviderInfo {
            return { id: provider, name: 'stub' };
        }

        override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
            return Promise.resolve({
                provider,
                id: model,
                name: model,
                context: { contextWindow: 100_000 },
                reasoning: { efforts: [{ id: 'low' as ReasoningEffortId, name: 'low' }] },
            });
        }

        override listModels(): Promise<never[]> {
            return Promise.resolve([]);
        }

        override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
            seen.push(options.reasoningEffort);
            yield { type: 'block-start', index: 0, blockType: 'text' };
            yield { type: 'text-delta', index: 0, text: 'ok' };
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
            yield { type: 'finish', reason: { kind: 'stop' } };
        }
    }
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        ctx.llm.registerAdapter(['stub'], new StubAdapter());
        const selection = selectModelPreset(ctx, {});
        assert.equal(selection.reasoningEffort, 'low', 'the selection must carry the configured effort');
        const live = await createLiveAgent(ctx, selection);
        try {
            await sendPrompt(ctx, live, 'hi');
            assert.ok(seen.length > 0, 'the adapter must have been called');
            assert.equal(seen[0], 'low', 'the request must carry the configured reasoning effort');
        } finally {
            await live.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
