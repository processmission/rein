import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bootRein, type ReinRuntime } from '../src/boot.ts';
import { createLiveAgent, resumeLiveAgent, selectModelPreset } from '../src/driver.ts';
import { createTerminal } from '../src/term.ts';
import { sessionsRoot } from '../src/paths.ts';

const home = mkdtempSync(join(tmpdir(), 'rein-boot-home-'));
const work = mkdtempSync(join(tmpdir(), 'rein-boot-work-'));

test('boot composes the full host plane and the minimal preset', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        // Roster carries the shipped minimal preset and the user root.
        const presets = await ctx.agentPresets.list();
        assert.deepEqual(presets.map((p) => `${p.id}:${p.trust}`), ['minimal:system']);
        assert.equal(ctx.agentPresets.defaultId, 'minimal');
        // Core services present.
        assert.ok(ctx.get('agents'));
        assert.ok(ctx.get('sessions'));
        assert.ok(ctx.get('tools'));
        assert.ok(ctx.get('approval'));
        assert.ok(ctx.get('settings'));
        assert.ok(ctx.get('sessionPersistence'));
        assert.ok(ctx.get('tokenMeter'));
        assert.ok(ctx.get('agentDefaultModel'));
        assert.ok(ctx.get('systemPrompt'));
        // Settings paths point at the rein home, never the dsh home — now
        // carried by the context-owned runtime facts.
        const runtime = ctx.get('reinRuntime') as ReinRuntime;
        assert.equal(runtime.home, home);
        assert.equal(runtime.projectRoot, null);
        assert.equal(runtime.configPath, join(home, 'cordis.yml'));
        assert.equal(runtime.sessionsRoot, join(home, 'sessions'));
        assert.equal(ctx.settings.documentPath, join(home, 'settings.yaml'));
    } finally {
        await ctx.fiber.dispose();
    }
});

test('boot keeps dsh configuration global while project skills and artifacts stay local', async () => {
    const project = mkdtempSync(join(tmpdir(), 'rein-boot-config-project-'));
    const projectHome = mkdtempSync(join(tmpdir(), 'rein-boot-config-home-'));
    const projectRoot = join(project, '.rein');
    try {
        mkdirSync(projectRoot, { recursive: true });
        writeFileSync(join(projectRoot, 'cordis.yml'), '[]\n');
        writeFileSync(join(projectRoot, 'settings.yaml'), 'agent-default-model:\n  provider: deepseek-official\n  model: deepseek-v4-pro\n');
        mkdirSync(join(projectRoot, 'skills', 'project-probe'), { recursive: true });
        writeFileSync(
            join(projectRoot, 'skills', 'project-probe', 'SKILL.md'),
            '---\nname: project-probe\ndescription: Project-level rein skill.\n---\n\n# Project probe\n',
        );
        const ctx = await bootRein({ cwd: project, home: projectHome, terminal: createTerminal({ yes: true }) });
        try {
            const runtime = ctx.get('reinRuntime') as ReinRuntime;
            assert.equal(runtime.home, projectHome);
            assert.equal(runtime.projectRoot, projectRoot);
            assert.equal(runtime.configPath, join(projectHome, 'cordis.yml'));
            assert.deepEqual(runtime.skillRoots.slice(0, 2), [
                join(projectRoot, 'skills'),
                join(projectHome, 'skills'),
            ]);
            assert.equal(runtime.sessionsRoot, join(projectRoot, 'sessions'));
            assert.equal(ctx.settings.documentPath, join(projectHome, 'settings.yaml'));
            assert.equal(selectModelPreset(ctx, {}).model, 'deepseek-v4-flash');
            const skills = await ctx.skills.list({ cwd: project });
            assert.ok(skills.some((skill) => skill.name === 'project-probe'));
        } finally {
            await ctx.fiber.dispose();
        }
    } finally {
        rmSync(project, { recursive: true, force: true });
        rmSync(projectHome, { recursive: true, force: true });
    }
});

test('session creation mounts the preset and records durable metadata', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        const selection = selectModelPreset(ctx, {});
        assert.equal(selection.provider, 'deepseek-official');
        assert.equal(selection.model, 'deepseek-v4-flash');
        assert.equal(selection.presetId, 'minimal');
        const live = await createLiveAgent(ctx, selection);
        try {
            const session = live.handle.agent.session;
            assert.equal(session.header.agentPreset, 'minimal');
            assert.equal(session.header.cwd, work, 'session metadata must carry the supplied runtime cwd');
            assert.equal(live.handle.agent.status, 'idle');
        } finally {
            await live.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
    }
});

test('model and preset selection honors flags and dsh settings', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        assert.equal(selectModelPreset(ctx, { model: 'deepseek-v4-pro' }).model, 'deepseek-v4-pro');
        assert.equal(selectModelPreset(ctx, { preset: 'minimal' }).presetId, 'minimal');
        await ctx.agentDefaultModel.saveSelection({ provider: 'deepseek-official', model: 'deepseek-v4-pro' });
        assert.equal(selectModelPreset(ctx, {}).model, 'deepseek-v4-pro');
    } finally {
        await ctx.fiber.dispose();
    }
});

test('disposed sessions persist and resume', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        const selection = selectModelPreset(ctx, {});
        const created = await createLiveAgent(ctx, selection);
        const id = String(created.handle.agent.id);
        // A zero-event session has no artifact yet; append one log-only event
        // so the backend materializes the header file (as real turns do).
        created.handle.agent.session.append('todo/write', { todos: [] });
        await ctx.sessions.flush(created.handle.agent.session);
        await created.handle.dispose();

        const headers = await ctx.sessionPersistence.list();
        assert.ok(headers.some((h) => String(h.id) === id), 'session header persisted after dispose');

        const resumed = await resumeLiveAgent(ctx, id, selection);
        try {
            assert.equal(String(resumed.handle.agent.id), id);
            assert.equal(resumed.handle.agent.session.header.cwd, work);
        } finally {
            await resumed.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
    }
});

test('project-level sessions root wins over the home fallback', async () => {
    const project = mkdtempSync(join(tmpdir(), 'rein-boot-proj-'));
    try {
        mkdirSync(join(project, '.rein'));
        const ctx = await bootRein({ cwd: project, home, terminal: createTerminal({ yes: true }) });
        try {
            assert.equal(sessionsRoot(project), join(project, '.rein', 'sessions'));
            const runtime = ctx.get('reinRuntime') as { sessionsRoot: string };
            assert.equal(runtime.sessionsRoot, join(project, '.rein', 'sessions'));
        } finally {
            await ctx.fiber.dispose();
        }
    } finally {
        rmSync(project, { recursive: true, force: true });
    }
});

test('session ids are full UUIDs and distinct across creations', async () => {
    const ctx = await bootRein({ cwd: work, home, terminal: createTerminal({ yes: true }) });
    try {
        const selection = selectModelPreset(ctx, {});
        const first = await createLiveAgent(ctx, selection);
        const second = await createLiveAgent(ctx, selection);
        try {
            const a = String(first.handle.agent.id);
            const b = String(second.handle.agent.id);
            assert.match(a, /^rein-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
            assert.match(b, /^rein-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
            assert.notEqual(a, b, 'concurrent sessions must never collide');
        } finally {
            await second.handle.dispose();
            await first.handle.dispose();
        }
    } finally {
        await ctx.fiber.dispose();
    }
});

test.after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
});
