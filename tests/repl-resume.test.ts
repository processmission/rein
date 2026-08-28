/**
 * Non-destructive `/resume`: building the resumed agent happens BEFORE the
 * current session is disposed, so a failed `/resume` keeps the active
 * session and the next prompt continues on it.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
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

    override listModels(): Promise<never[]> {
        return Promise.resolve([]);
    }

    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'ok' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
    }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('a failed /resume keeps the active session and the next prompt continues on it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-replresume-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-replresume-work-'));
    // Route the agent at the stub provider through the default-model settings.
    writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n');
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (chunk: Buffer) => {
        out += chunk.toString();
    });
    const term = createTerminal({ yes: false, stdin: input, stdout: output, stderr: output, isTTY: true });
    const ctx = await bootRein({ cwd: work, home, terminal: term });
    try {
        ctx.llm.registerAdapter(['stub'], new StubAdapter());
        const sessionIds = new Set<string>();
        const commandEvents: string[] = [];
        ctx.on('session/event', (session, event) => {
            sessionIds.add(String(session.id));
            if (event.type === 'command/run' || event.type === 'command/done') commandEvents.push(event.type);
        });
        const repl = startRepl(ctx, term, {});
        const deadline = Date.now() + 15_000;
        // The first prompt lazily creates session A (non-TTY runner stdin).
        input.write('one\n');
        while (Date.now() < deadline && !out.includes('session ')) await sleep(100);
        assert.ok(out.includes('session '), 'the startup session must be announced');
        while (Date.now() < deadline && !out.includes('ok')) await sleep(100);
        assert.ok(out.includes('ok'), 'the first prompt must complete');
        while (Date.now() < deadline && (out.match(/❯ /g)?.length ?? 0) < 2) await sleep(100);
        assert.ok((out.match(/❯ /g)?.length ?? 0) >= 2, 'the first turn must return to the prompt');
        assert.equal(out.match(/^session /gm)?.length ?? 0, 1);
        // Failed resume: A must stay live.
        const promptsBeforeResume = out.match(/❯ /g)?.length ?? 0;
        input.write('/resume rein-does-not-exist\n');
        while (Date.now() < deadline && (out.match(/❯ /g)?.length ?? 0) <= promptsBeforeResume) await sleep(100);
        assert.ok((out.match(/❯ /g)?.length ?? 0) > promptsBeforeResume, 'the failed resume must settle before another prompt is accepted');
        // The next prompt continues on A — no new session announcement.
        input.write('two\n');
        while (Date.now() < deadline && (out.match(/ok/g)?.length ?? 0) < 2) await sleep(100);
        assert.ok((out.match(/ok/g)?.length ?? 0) >= 2, 'the next prompt must complete on the active session');
        while (Date.now() < deadline && (out.match(/❯ /g)?.length ?? 0) <= promptsBeforeResume + 1) await sleep(100);
        assert.ok((out.match(/❯ /g)?.length ?? 0) > promptsBeforeResume + 1, 'the continued turn must return to the prompt');
        input.write('/quit\n');
        const code = await repl;
        assert.equal(code, 1, 'the failed /resume leaves a failing status');
        assert.equal(out.match(/^session /gm)?.length ?? 0, 1, 'no fresh session may be announced');
        assert.equal(sessionIds.size, 1, 'exactly one session must exist across the whole REPL run');
        assert.ok(commandEvents.includes('command/run'), 'slash commands must enter the dsh command lifecycle');
        assert.ok(commandEvents.includes('command/done'), 'slash commands must settle in the dsh command lifecycle');
    } finally {
        await ctx.fiber.dispose();
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
