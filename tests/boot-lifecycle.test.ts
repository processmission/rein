/**
 * Boot lifecycle hygiene: every bootRein installs one unhandledRejection
 * handler; disposing the root context must remove it (and a failed boot must
 * not leak it), so repeated boots in one process never stack listeners.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bootRein } from '../src/boot.ts';
import { createTerminal } from '../src/term.ts';

test('repeated boots and disposals do not stack fail-loud listeners', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-lifecycle-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-lifecycle-work-'));
    try {
        const baseline = process.listenerCount('unhandledRejection');
        for (let i = 0; i < 3; i++) {
            const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
            assert.equal(process.listenerCount('unhandledRejection'), baseline + 1, `boot ${i} must install exactly one handler`);
            await ctx.fiber.dispose();
            assert.equal(process.listenerCount('unhandledRejection'), baseline, `disposal ${i} must remove the handler`);
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});

test('a failed boot does not leak the fail-loud listener', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-lifecycle-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-lifecycle-work-'));
    try {
        const baseline = process.listenerCount('unhandledRejection');
        // A broken template (invalid YAML row) makes boot fail after the
        // handler was installed.
        const { writeFileSync } = await import('node:fs');
        writeFileSync(join(home, 'cordis.yml'), '- id: broken\\n  name: !!js (\\n');
        await assert.rejects(bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) }));
        assert.equal(process.listenerCount('unhandledRejection'), baseline, 'a failed boot must uninstall its handler');
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});
