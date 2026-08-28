import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../src/boot.ts';
import { startRepl } from '../src/plugins/repl.ts';
import { createTerminal } from '../src/term.ts';

class StubAdapter extends LlmAdapter {
    override providerInfo(provider: string): LlmProviderInfo {
        return { id: provider, name: 'stub' };
    }

    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } });
    }

    override listModels(provider: string): Promise<LlmModelInfo[]> {
        return Promise.resolve([
            { provider, id: 'stub-model', name: 'stub-model' },
            { provider, id: 'other', name: 'other' },
        ]);
    }

    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'ok' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
    }
}

interface Fixture {
    home: string;
    work: string;
    input: PassThrough;
    output: PassThrough;
    term: ReturnType<typeof createTerminal>;
    ctx: Awaited<ReturnType<typeof bootRein>>;
    rendered: string;
}

async function createFixture(): Promise<Fixture> {
    const home = mkdtempSync(join(tmpdir(), 'rein-lifecycle-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-lifecycle-work-'));
    writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n');
    const input = new PassThrough();
    const output = new PassThrough();
    const term = createTerminal({ yes: true, stdin: input, stdout: output, stderr: output, isTTY: false });
    const ctx = await bootRein({ cwd: work, home, terminal: term });
    ctx.llm.registerAdapter(['stub'], new StubAdapter());
    const fixture: Fixture = { home, work, input, output, term, ctx, rendered: '' };
    output.on('data', (chunk: Buffer) => {
        fixture.rendered += chunk.toString();
    });
    return fixture;
}

async function closeFixture(fixture: Fixture): Promise<void> {
    fixture.term.close();
    await fixture.ctx.fiber.dispose();
    rmSync(fixture.home, { recursive: true, force: true });
    rmSync(fixture.work, { recursive: true, force: true });
}

function recordUserPrompts(ctx: Fixture['ctx']): { ids: Map<string, string[]>; dispose: () => void } {
    const ids = new Map<string, string[]>();
    const dispose = ctx.on('session/event', (session, event) => {
        if (event.type !== 'user/message' || event.data.source.kind !== 'user') return;
        const text = event.data.content
            .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
            .map(block => block.text)
            .join('');
        ids.set(String(session.id), [...(ids.get(String(session.id)) ?? []), text]);
    });
    return { ids, dispose };
}

test('REPL /new creates a second session and keeps both histories independent', async () => {
    const fixture = await createFixture();
    const prompts = recordUserPrompts(fixture.ctx);
    try {
        const repl = startRepl(fixture.ctx, fixture.term);
        fixture.input.end(['first', '/new', 'second', '/q', ''].join('\n'));
        assert.equal(await repl, 0, fixture.rendered);

        assert.equal(prompts.ids.size, 2);
        assert.deepEqual([...prompts.ids.values()].map(items => items[0]), ['first', 'second']);
        const persisted = await fixture.ctx.sessionPersistence.list();
        assert.equal(persisted.length, 2);
        assert.match(fixture.rendered, /session rein-/);
    } finally {
        prompts.dispose();
        await closeFixture(fixture);
    }
});

test('REPL /fork copies the current history but leaves subsequent prompts on the source', async () => {
    const fixture = await createFixture();
    const prompts = recordUserPrompts(fixture.ctx);
    try {
        const repl = startRepl(fixture.ctx, fixture.term);
        fixture.input.end(['first', '/fork', 'after-fork', '/q', ''].join('\n'));
        assert.equal(await repl, 0, fixture.rendered);

        assert.equal(prompts.ids.size, 1);
        assert.deepEqual([...prompts.ids.values()][0], ['first', 'after-fork']);
        const sourceId = [...prompts.ids.keys()][0];
        const persisted = await fixture.ctx.sessionPersistence.list();
        assert.equal(persisted.length, 2);
        const fork = persisted.find(session => String(session.id) !== sourceId);
        assert.ok(fork);
        assert.equal(fork.parentSession, undefined);
        assert.ok((fork.seedLength ?? 0) > 0);
        assert.match(fixture.rendered, /Fork|fork/);
    } finally {
        prompts.dispose();
        await closeFixture(fixture);
    }
});

test('REPL /model forks the history, adopts the new route, and persists the preference', async () => {
    const fixture = await createFixture();
    const prompts = recordUserPrompts(fixture.ctx);
    try {
        const repl = startRepl(fixture.ctx, fixture.term);
        fixture.input.end(['first', '/model stub/other', 'second', '/q', ''].join('\n'));
        // Keep command processing and persistence assertions below the same
        // turn boundary as the other lifecycle cases.
        assert.equal(await repl, 0, fixture.rendered);

        assert.equal(prompts.ids.size, 2);
        const sourceId = [...prompts.ids.entries()].find(([, items]) => items.includes('first'))?.[0];
        const childId = [...prompts.ids.entries()].find(([, items]) => items.includes('second'))?.[0];
        assert.ok(sourceId);
        assert.ok(childId);
        assert.notEqual(sourceId, childId);
        const persisted = await fixture.ctx.sessionPersistence.list();
        const child = persisted.find(session => String(session.id) === childId);
        assert.ok(child);
        assert.equal(String(child.parentSession), sourceId);
        assert.ok(typeof child.seedLength === 'number' && child.seedLength > 0);
        const preference = JSON.parse(readFileSync(join(fixture.home, 'model.json'), 'utf8')) as { provider: string; model: string };
        assert.deepEqual(preference, { provider: 'stub', model: 'other' });
        assert.match(fixture.rendered, /model stub\/other/);
    } finally {
        prompts.dispose();
        await closeFixture(fixture);
    }
});
