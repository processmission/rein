/**
 * Runtime cwd seam: bootRein({ cwd }) must thread one working
 * directory into session metadata, the persistent bash, and the fs/editor
 * adapters — none of them may consult the process-global cwd, and a missing
 * runtime cwd must fail loud instead of falling back.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../src/boot.ts';
import { createLiveAgent, sendPrompt } from '../src/driver.ts';
import { createTerminal } from '../src/term.ts';

function makeStubAdapter(work: string): LlmAdapter {
    return new (class extends LlmAdapter {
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
            const hasToolResult = reversed[0]?.role === 'user' && reversed[0].content.some((b) => b.type === 'tool-result');
            if (hasToolResult) {
                yield { type: 'block-start', index: 0, blockType: 'text' };
                yield { type: 'text-delta', index: 0, text: 'cwd ok' };
                yield { type: 'block-end', index: 0, block: { type: 'text', text: 'cwd ok' } };
                yield { type: 'finish', reason: { kind: 'stop' } };
                return;
            }
            // One step, two tools: bash pwd and the editor creating a file.
            yield { type: 'block-start', index: 0, blockType: 'tool-call' };
            yield { type: 'tool-call-delta', index: 0, id: 'call-pwd' as never, name: 'bash', argumentsDelta: '{"command":"pwd"}' };
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-pwd' as never, name: 'bash', arguments: '{"command":"pwd"}' } };
            yield { type: 'block-start', index: 1, blockType: 'tool-call' };
            yield {
                type: 'tool-call-delta',
                index: 1,
                id: 'call-create' as never,
                name: 'str_replace_editor',
                argumentsDelta: JSON.stringify({ command: 'create', path: join(work, 'created.txt'), file_text: 'hello' }),
            };
            yield {
                type: 'block-end',
                index: 1,
                block: { type: 'tool-call', id: 'call-create' as never, name: 'str_replace_editor', arguments: JSON.stringify({ command: 'create', path: join(work, 'created.txt'), file_text: 'hello' }) },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
        }
    })();
}

test('session metadata, bash, and the editor/fs adapter use the supplied runtime cwd', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-cwd-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-cwd-work-'));
    try {
        assert.notEqual(work, process.cwd(), 'the supplied cwd must differ from the process cwd for this test');
        const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
        try {
            assert.equal((ctx.get('reinRuntime') as { cwd: string }).cwd, work);
            ctx.llm.registerAdapter(['stub'], makeStubAdapter(work));
            const live = await createLiveAgent(ctx, { provider: 'stub', model: 'stub-model', presetId: 'minimal' });
            try {
                assert.equal(live.handle.agent.session.header.cwd, work, 'session metadata must record the supplied cwd');
                await sendPrompt(ctx, live, 'set up the workspace');
                const results = live.handle.agent.session.events.filter((e) => e.type === 'tool/result');
                assert.equal(results.length, 2);
                const pwdResult = results[0];
                const pwdBlock = pwdResult.type === 'tool/result' ? pwdResult.data.message.content[0] : null;
                const pwdText = pwdBlock !== null && pwdBlock.type === 'tool-result' ? pwdBlock.content.map((b) => (b.type === 'text' ? b.text : '')).join('') : '';
                assert.match(pwdText, new RegExp(work.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$'), 'bash pwd must report the supplied cwd');
                const createResult = results[1];
                const createBlock = createResult.type === 'tool/result' ? createResult.data.message.content[0] : null;
                assert.equal(createBlock !== null && createBlock.type === 'tool-result' ? createBlock.isError : true, false, 'editor create must succeed');
                assert.ok(existsSync(join(work, 'created.txt')), 'the editor must create the file under the supplied cwd');
            } finally {
                await live.handle.dispose();
            }
        } finally {
            await ctx.fiber.dispose();
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});

test('a second runtime is rejected while the first owns dsh home state', async () => {
    const homeA = mkdtempSync(join(tmpdir(), 'rein-cwd-a-home-'));
    const workA = mkdtempSync(join(tmpdir(), 'rein-cwd-a-work-'));
    const homeB = mkdtempSync(join(tmpdir(), 'rein-cwd-b-home-'));
    const workB = mkdtempSync(join(tmpdir(), 'rein-cwd-b-work-'));
    try {
        const ctxA = await bootRein({ cwd: workA, home: homeA, terminal: createTerminal({ yes: true }) });
        try {
            await assert.rejects(
                bootRein({ cwd: workB, home: homeB, terminal: createTerminal({ yes: true }) }),
                /only one booted runtime/,
            );
            assert.equal((ctxA.get('reinRuntime') as { cwd: string }).cwd, workA);
        } finally {
            await ctxA.fiber.dispose();
        }
    } finally {
        rmSync(homeA, { recursive: true, force: true });
        rmSync(workA, { recursive: true, force: true });
        rmSync(homeB, { recursive: true, force: true });
        rmSync(workB, { recursive: true, force: true });
    }
});
