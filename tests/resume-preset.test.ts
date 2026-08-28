/**
 * `--preset` on resume (run-only override): a blank session may be resumed
 * under an explicitly requested preset (recorded as `agent-preset/selected`
 * so the durable log stays honest), while a session with turn history
 * recorded under another preset refuses the override.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveSessionPreset } from '@deepseek-ai/dsh-agent-presets';
import { bootRein } from '../src/boot.ts';
import { createLiveAgent, resumeLiveAgent, selectModelPreset } from '../src/driver.ts';
import { createTerminal } from '../src/term.ts';

const home = mkdtempSync(join(tmpdir(), 'rein-resume-home-'));
const work = mkdtempSync(join(tmpdir(), 'rein-resume-work-'));

async function ensureCopied(ctx: Awaited<ReturnType<typeof bootRein>>): Promise<void> {
    try {
        await ctx.agentPresets.copy('minimal', 'copied');
    } catch {
        /* already copied by an earlier test in this file */
    }
}

test('resuming without an override recomposes the recorded preset', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        const selection = selectModelPreset(ctx, {});
        const created = await createLiveAgent(ctx, selection);
        const id = String(created.handle.agent.id);
        created.handle.agent.session.append('todo/write', { todos: [] });
        await ctx.sessions.flush(created.handle.agent.session);
        await created.handle.dispose();

        const resumed = await resumeLiveAgent(ctx, id, selection);
        try {
            assert.equal(resumed.selection.presetId, 'minimal', 'recorded preset must win without an override');
            assert.equal(resumed.handle.agent.session.header.agentPreset, 'minimal');
        } finally {
            await resumed.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
    }
});

test('an explicit preset override wins for a blank session and is recorded', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        await ensureCopied(ctx);
        const selection = selectModelPreset(ctx, {});
        const created = await createLiveAgent(ctx, selection);
        const id = String(created.handle.agent.id);
        created.handle.agent.session.append('todo/write', { todos: [] });
        await ctx.sessions.flush(created.handle.agent.session);
        await created.handle.dispose();

        const resumed = await resumeLiveAgent(ctx, id, selection, 'copied');
        try {
            assert.equal(resumed.selection.presetId, 'copied', 'explicit override must win over the recorded preset');
            const session = resumed.handle.agent.session;
            assert.equal(resolveSessionPreset({ header: session.header, events: session.events }), 'copied');
            assert.equal(session.header.agentPreset, 'minimal', 'the creation header stays a creation fact');
            assert.ok(session.events.some((e) => e.type === 'agent-preset/selected' && e.data.agentPreset === 'copied'));
        } finally {
            await resumed.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
    }
});

test('an override is refused once the session has turn history', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        await ensureCopied(ctx);
        const selection = selectModelPreset(ctx, {});
        const created = await createLiveAgent(ctx, selection);
        const id = String(created.handle.agent.id);
        created.handle.agent.session.append('todo/write', { todos: [] });
        created.handle.agent.session.append('turn/start', { turn: 1 });
        created.handle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
        await ctx.sessions.flush(created.handle.agent.session);
        await created.handle.dispose();

        await assert.rejects(resumeLiveAgent(ctx, id, selection, 'copied'), /history recorded under "minimal"/);
        // Without the override the same session resumes normally.
        const resumed = await resumeLiveAgent(ctx, id, selection);
        await resumed.handle.dispose();
    } finally {
        await ctx.fiber.dispose();
    }
});

test('an override is refused when turn history lacks preset metadata', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        await ensureCopied(ctx);
        const selection = selectModelPreset(ctx, {});
        // A legacy/corrupt persisted session: no agentPreset header metadata.
        const { SessionId } = await import('@deepseek-ai/dsh-session');
        const { randomUUID } = await import('node:crypto');
        const { installModelSelection } = await import('@deepseek-ai/dsh-agent');
        const handle = await ctx.agents.create({
            sessionId: SessionId(`rein-${randomUUID()}`),
            meta: { cwd: work },
            agentOptions: { provider: selection.provider, model: selection.model },
            setup: async (agentCtx) => {
                installModelSelection(agentCtx, { current: { provider: selection.provider, model: selection.model }, assembled: undefined });
                await ctx.agentPresets.mount(agentCtx, 'minimal');
            },
        });
        const id = String(handle.agent.id);
        handle.agent.session.append('turn/start', { turn: 1 });
        handle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
        await ctx.sessions.flush(handle.agent.session);
        await handle.dispose();
        // No recorded preset + turn history: any override must fail closed.
        await assert.rejects(resumeLiveAgent(ctx, id, selection, 'copied'), /history recorded under "unknown/);
        // Without an override the session resumes under the roster default.
        const resumed = await resumeLiveAgent(ctx, id, selection);
        await resumed.handle.dispose();
    } finally {
        await ctx.fiber.dispose();
    }
});

test.after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
});
