/**
 * REPL failure policy: session-creation and resume failures must produce a
 * failing exit status, and a failed explicit resume must never degrade into
 * a silently fresh session.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const runCli = (home: string, args: string[], input: string): { status: number; stdout: string; stderr: string } => {
    const result = spawnSync(process.execPath, [join(repoRoot, 'dist', 'bin.js'), ...args], {
        cwd: home,
        input,
        encoding: 'utf8',
        timeout: 60_000,
        env: { PATH: process.env.PATH ?? '', HOME: home, REIN_HOME: home, DSH_SHELL: '' },
    });
    return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

test('a completed interactive one-shot approval exits after the terminal closes', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-askapprove-home-'));
    const work = join(home, 'work');
    mkdirSync(work, { recursive: true });
    try {
        // The child runs the real ask runner with an interactive terminal; we
        // answer the pending approval and expect the process to exit on its
        // own (the terminal close in the outer finally releases the TTY).
        const result = spawnSync(
            process.execPath,
            ['--import', 'tsx', join(repoRoot, 'tests', 'fixtures', 'ask-approval-child.ts')],
            {
                cwd: repoRoot,
                input: 'y\n',
                encoding: 'utf8',
                timeout: 30_000,
                env: { ...process.env, PATH: process.env.PATH ?? '', REPL_HOME: home, REPL_WORK: work, DSH_SHELL: '' },
            },
        );
        assert.notEqual(result.status, null, 'the child must exit on its own');
        assert.equal(result.status, 0, `expected a completed run, got ${result.status}: ${result.stderr}`);
        assert.match(result.stdout ?? '', /approved|approve bash/, 'the approval must have been answered and the turn completed');
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('a cwd beneath HOME does not hang the CLI on the home marker', () => {
    const base = mkdtempSync(join(tmpdir(), 'rein-underhome-'));
    const work = join(base, 'work');
    mkdirSync(work, { recursive: true });
    try {
        const result = spawnSync(
            process.execPath,
            [join(repoRoot, 'dist', 'bin.js'), 'ask', 'hello'],
            {
                cwd: work,
                input: '',
                encoding: 'utf8',
                timeout: 20_000,
                env: { PATH: process.env.PATH ?? '', HOME: base, DSH_SHELL: '' },
            },
        );
        assert.notEqual(result.status, null, 'the CLI must exit on its own');
        assert.ok(result.status === 1 || result.status === 2, `expected a clean failure, got ${result.status}`);
        assert.match(result.stderr ?? '', /MISSING_CREDENTIAL/);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('a missing preset fails the piped REPL with a non-zero exit', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-replfail-home-'));
    try {
        const result = runCli(home, ['--preset', 'definitely-missing'], 'hello\n');
        assert.notEqual(result.status, 0, `expected a failing exit, got ${result.status}`);
        assert.match(result.stderr, /preset/, 'the failure must be reported');
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('an adapter failure in a turn exits the piped REPL with a failing status', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-replfail-home-'));
    try {
        const result = spawnSync(
            process.execPath,
            ['--import', 'tsx', join(repoRoot, 'tests', 'fixtures', 'repl-child.ts')],
            {
                cwd: repoRoot,
                input: 'hello\n',
                encoding: 'utf8',
                timeout: 60_000,
                env: { ...process.env, PATH: process.env.PATH ?? '', REPL_HOME: home, REPL_WORK: join(home, 'work'), DSH_SHELL: '' },
            },
        );
        assert.notEqual(result.status, 0, `expected a failing exit, got ${result.status}`);
        assert.match(result.stderr ?? '', /adapter exploded/, 'the turn failure must be reported');
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('a failed --resume fails the piped REPL and never starts a fresh session', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-replfail-home-'));
    try {
        const result = runCli(home, ['--resume', 'rein-does-not-exist'], 'hello\n');
        assert.notEqual(result.status, 0, `expected a failing exit, got ${result.status}`);
        assert.match(result.stderr, /rein-does-not-exist|resume|session/i, 'the resume failure must be reported');
        assert.doesNotMatch(result.stdout, /^session /m, 'no fresh session may be created after the failed resume');
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
