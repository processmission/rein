/**
 * REPL completion is sourced from dsh-commands, including commands registered
 * after the REPL plugin was mounted.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CommandInvocation } from '@deepseek-ai/dsh-commands';
import { bootRein } from '../src/boot.ts';
import { startRepl } from '../src/plugins/repl.ts';
import { createTerminal } from '../src/term.ts';

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function waitFor(value: () => string, pattern: RegExp): Promise<string> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        const current = value();
        if (pattern.test(current)) return current;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return value();
}

test('REPL completes commands from the live dsh registry', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-completion-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-completion-work-'));
    const input = new PassThrough();
    const output = new PassThrough();
    let rendered = '';
    output.on('data', (chunk: Buffer) => {
        rendered += chunk.toString();
    });
    const term = createTerminal({ yes: true, stdin: input, stdout: output, stderr: output, isTTY: true });
    const ctx = await bootRein({ cwd: work, home, terminal: term });
    const unregister = ctx.commands.register({
        name: 'zoom',
        description: 'Run the completion probe.',
        handler: (_invocation: CommandInvocation) => ({ kind: 'success', text: 'zoomed' }),
    });
    const unregisterZebra = ctx.commands.register({
        name: 'zebra',
        description: 'Browse the striped completion probe.',
        handler: (_invocation: CommandInvocation) => ({ kind: 'success', text: 'striped' }),
    });
    try {
        const repl = startRepl(ctx, term);
        await tick();
        input.write('/zo');
        await tick();
        input.write('\t');
        await tick();
        input.write('\n');
        await waitFor(() => rendered, /zoomed/);
        assert.match(rendered, /\/zoom/);
        assert.match(rendered, /zoomed/);
        assert.doesNotMatch(rendered, /unknown command \/zo/);

        const reprompted = await waitFor(() => rendered, /zoomed[\s\S]*❯ /);
        assert.match(reprompted, /zoomed[\s\S]*❯ /);
        input.write('/z');
        await new Promise(resolve => setTimeout(resolve, 50));
        input.write('\t');
        await new Promise(resolve => setTimeout(resolve, 100));
        input.write('\t');
        const formatted = await waitFor(() => rendered, /\/zebra\s+Browse the striped completion probe\./);
        assert.match(formatted, /\/zebra\s+Browse the striped completion probe\./);
        assert.match(formatted, /\/zoom\s+Run the completion probe\./);
        input.write('\x15/quit\n');
        const code = await repl;
        assert.equal(code, 0);
    } finally {
        unregisterZebra();
        unregister();
        term.close();
        await ctx.fiber.dispose();
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
