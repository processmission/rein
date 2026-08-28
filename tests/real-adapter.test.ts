/**
 * Official dsh adapter home seam (D017): the DeepSeek adapter must persist its
 * anonymous user id under the explicit rein home only. It must never fall back
 * to the default dsh home. boot supplies the official DSH_HOME input for the
 * runtime lifetime.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { test } from 'node:test';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('the real adapter writes its anonymous user id under the rein home only', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-adapter-home-'));
    // Snapshot the real dsh id file (created by earlier probes in this
    // environment): the child must not create or modify it.
    const realDshId = join(homedir(), '.dsh', '.anonymous-user-id');
    const realMtime = existsSync(realDshId) ? statSync(realDshId).mtimeMs : null;
    let child: ChildProcess | null = null;
    try {
        child = spawn(process.execPath, [join(repoRoot, 'dist', 'bin.js'), 'ask', 'say hi'], {
            cwd: home,
            env: {
                PATH: process.env.PATH ?? '',
                HOME: home,
                REIN_HOME: join(home, '.rein'),
                DEEPSEEK_API_KEY: 'review-fake-key',
                DEEPSEEK_BASE_URL: 'http://127.0.0.1:1',
                DSH_SHELL: '',
            },
            stdio: 'ignore',
        });
        // The id is resolved at request preparation, before the (failing)
        // network call: its appearance proves the adapter reached the seam.
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline && !existsSync(join(home, '.rein', '.anonymous-user-id'))) {
            await sleep(200);
        }
        assert.ok(existsSync(join(home, '.rein', '.anonymous-user-id')), 'the anonymous user id must live under the rein home');
        assert.ok(!existsSync(join(home, '.dsh')), 'the dsh home must never be created under the test HOME');
        const afterMtime = existsSync(realDshId) ? statSync(realDshId).mtimeMs : null;
        assert.equal(afterMtime, realMtime, 'the real ~/.dsh id file must stay untouched');
    } finally {
        if (child !== null && child.exitCode === null) child.kill('SIGKILL');
        rmSync(home, { recursive: true, force: true });
    }
});
