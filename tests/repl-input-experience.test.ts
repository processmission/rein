import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../src/boot.ts';
import { startRepl } from '../src/plugins/repl.ts';
import { createTerminal } from '../src/term.ts';

class CaptureAdapter extends LlmAdapter {
    readonly prompts: string[] = [];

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
        const user = [...options.messages].reverse().find(message => message.role === 'user' && message.source.kind === 'user');
        const block = user?.content.find(item => item.type === 'text');
        if (block?.type === 'text') this.prompts.push(block.text);
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'ok' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
    }
}

test('REPL exposes primary/continuation prompts and searchable bounded help', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-input-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-input-work-'));
    const input = new PassThrough();
    const output = new PassThrough();
    let rendered = '';
    output.on('data', chunk => {
        rendered += chunk.toString();
    });
    writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n');
    mkdirSync(join(work, '.rein'));
    const term = createTerminal({
        yes: true,
        stdin: input,
        stdout: output,
        stderr: output,
        isTTY: false,
        humanInteractive: true,
    });
    const ctx = await bootRein({ cwd: work, home, terminal: term });
    const adapter = new CaptureAdapter();
    try {
        ctx.llm.registerAdapter(['stub'], adapter);
        const repl = startRepl(ctx, term);
        input.end(['first line\\', 'second line', '/help workspace', '/', '/quit', ''].join('\n'));
        assert.equal(await repl, 0);

        assert.deepEqual(adapter.prompts, ['first line\nsecond line']);
        assert.match(rendered, /· \/help for commands/);
        assert.match(rendered, /❯ … /, 'line transports render primary then continuation prompts');
        assert.match(rendered, /Commands \d+ · 1 matching “workspace”/);
        assert.match(rendered, /\/workspace\s+Resume, rename, or open a workspace/);
        assert.match(rendered, /Search: \/help <text>/);
        assert.doesNotMatch(rendered, /\x1b\]2;/, 'non-TTY output must not contain terminal titles');

        const history = readFileSync(join(home, 'history.jsonl'), 'utf8');
        assert.match(history, /first line\\nsecond line/);
        assert.match(history, /\/help workspace/);
        assert.match(history, /\/quit/);
    } finally {
        term.close();
        await ctx.fiber.dispose();
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
