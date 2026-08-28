/**
 * Idle SIGINT regression: Ctrl-C at the REPL prompt must settle the pending
 * terminal read and end the loop; the process-level listener must be removed
 * during teardown.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { createTerminal } from '../src/term.ts';

const repoRoot = join(import.meta.dirname, '..');

test('interrupt settles a pending piped question with rejection', async () => {
    const term = createTerminal({ yes: false });
    const pending = term.question('');
    term.interrupt();
    await assert.rejects(pending, /interrupted/);
    await assert.rejects(term.question(''), /interrupted/);
});

test('idle SIGINT ends a waiting CLI instead of hanging until input', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-sigint-home-'));
    try {
        const child = spawn(process.execPath, [join(repoRoot, 'dist', 'bin.js')], {
            cwd: home,
            env: { ...process.env, DSH_SHELL: '', REIN_HOME: home },
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (chunk: Buffer) => {
            out += chunk.toString();
        });
        // Give the CLI time to boot and park on the prompt, then SIGINT.
        await new Promise((resolve) => setTimeout(resolve, 2500));
        child.kill('SIGINT');
        const code: number = await new Promise((resolve) => {
            const deadline = setTimeout(() => {
                child.kill('SIGKILL');
                resolve(124);
            }, 10_000);
            child.on('exit', (c) => {
                clearTimeout(deadline);
                resolve(c ?? 1);
            });
        });
        child.stdin.end();
        assert.notEqual(code, 124, 'CLI hung on idle SIGINT');
        assert.equal(code, 0);
        void out;
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
