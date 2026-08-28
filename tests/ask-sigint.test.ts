/**
 * Ask-mode SIGINT seam: Ctrl-C during an active turn must cancel through the
 * agent (settling the turn so the dsh-owned process/PTY resource is cleaned
 * up) instead of terminating Node directly and leaving work behind.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { test } from 'node:test';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(repoRoot, 'tests', 'fixtures', 'ask-child.ts');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface RunResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}

async function runChild(home: string, work: string, scenario: string, interactive: boolean, marker: string): Promise<RunResult> {
    const child: ChildProcess = spawn(
        process.execPath,
        ['--import', 'tsx', fixture],
        {
            cwd: repoRoot,
            env: {
                ...process.env,
                DSH_SHELL: '',
                ASK_HOME: home,
                ASK_WORK: work,
                ASK_SCENARIO: scenario,
                ASK_INTERACTIVE: interactive ? '1' : '0',
            },
            stdio: ['pipe', 'pipe', 'pipe'],
        },
    );
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
    });
    child.stderr!.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
    });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !stdout.includes(marker)) {
        await sleep(100);
    }
    assert.ok(stdout.includes(marker), `child never reached the ${scenario} marker\nstdout: ${stdout.slice(0, 400)}\nstderr: ${stderr.slice(0, 400)}`);
    const started = Date.now();
    child.kill('SIGINT');
    const code = await new Promise<number>((resolve) => {
        const watchdog = setTimeout(() => {
            child.kill('SIGKILL');
            resolve(124);
        }, 20_000);
        child.on('exit', (c) => {
            clearTimeout(watchdog);
            resolve(c ?? 1);
        });
    });
    child.stdin!.end();
    assert.ok(Date.now() - started < 19_000, 'SIGINT must settle the turn promptly');
    return { code, stdout, stderr };
}

test('ask-mode SIGINT cancels an active bash call and exits 130', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-ask-sigint-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-ask-sigint-work-'));
    try {
        const { code } = await runChild(home, work, 'bash', false, '⚙ bash');
        assert.equal(code, 130, 'cancelled ask must exit 130');
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});

test('ask-mode SIGINT cancels a pending approval prompt and exits 130', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-ask-sigint-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-ask-sigint-work-'));
    try {
        const { code } = await runChild(home, work, 'approval', true, 'approve bash');
        assert.equal(code, 130, 'cancelled approval ask must exit 130');
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
