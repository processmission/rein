/**
 * Pack and install the published endpoint. The package must carry the dsh
 * composition and declare the official local subprocess/PTy providers; no
 * rein vendored implementation may be required at runtime.
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): { status: number; stdout: string; stderr: string } {
    const result = spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, DSH_SHELL: '', ...env },
        timeout: 300_000,
    });
    return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('packed tarball installs the official dsh runtime and boots', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rein-pack-'));
    try {
        const source = join(dir, 'source');
        const excluded = ['node_modules', 'dist', '.git'];
        cpSync(repoRoot, source, {
            recursive: true,
            filter: (path) => {
                const relative = path.slice(repoRoot.length + 1);
                return !excluded.some((entry) => relative === entry || relative.startsWith(entry + '/'));
            },
        });
        assert.ok(!existsSync(join(source, 'dist')));
        symlinkSync(join(repoRoot, 'node_modules'), join(source, 'node_modules'));

        const packed = run('npm', ['pack', source, '--silent'], dir);
        assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}\n${packed.stdout}`);
        const tarball = packed.stdout.trim().split('\n').at(-1)!;
        assert.match(tarball, /\.tgz$/);
        const archive = join(dir, tarball);
        const list = run('tar', ['tzf', archive], dir);
        assert.equal(list.status, 0, list.stderr);
        assert.match(list.stdout, /package\/dist\/bin\.js/);
        assert.match(list.stdout, /package\/dist\/plugins\/repl\.js/);
        assert.match(list.stdout, /package\/config\/presets\/minimal\/agent\.cordis\.yml/);
        assert.doesNotMatch(list.stdout, /package\/vendor\//);

        const manifest = JSON.parse(run('tar', ['xOf', archive, 'package/package.json'], dir).stdout) as { dependencies?: Record<string, string>; bin?: Record<string, string>; main?: string };
        for (const name of [
            '@deepseek-ai/dsh-commands',
            '@deepseek-ai/dsh-subprocess-local',
            '@deepseek-ai/dsh-terminal',
            '@deepseek-ai/dsh-terminal-bash',
            '@deepseek-ai/dsh-tool-bash-persistent',
        ]) {
            assert.equal(manifest.dependencies?.[name], '0.1.1-rc.2', `${name} must use the supported dsh release`);
        }

        const consumer = join(dir, 'consumer');
        mkdirSync(join(consumer, 'work'), { recursive: true });
        writeFileSync(
            join(consumer, 'package.json'),
            JSON.stringify({ name: 'consumer', private: true, dependencies: { '@processmission/rein': `file:../${tarball}` } }),
        );
        // pnpm 11 requires an explicit allow-list for the official provider's
        // postinstall/build scripts. This is deployment policy, not a rein
        // implementation of any native process or PTY code.
        writeFileSync(join(consumer, 'pnpm-workspace.yaml'), [
            'allowBuilds:',
            '  "@deepseek-ai/dsh-subprocess-local": true',
            '  koffi: true',
            '  node-pty: true',
            '  "@google/genai": false',
            '  protobufjs: false',
            '',
        ].join('\n'));
        const installed = run('pnpm', ['install', '--reporter', 'append-only'], consumer);
        assert.equal(installed.status, 0, `pnpm install failed: ${installed.stderr}\n${installed.stdout}`);
        const officialProviders = run('find', ['node_modules/.pnpm', '-maxdepth', '1', '-type', 'd'], consumer).stdout;
        assert.match(officialProviders, /@deepseek-ai\+dsh-subprocess-local@0\.1\.1-rc\.2/);
        assert.match(officialProviders, /@deepseek-ai\+dsh-terminal-bash@0\.1\.1-rc\.2/);

        const installedPackage = join(consumer, 'node_modules', '@processmission', 'rein', 'package.json');
        const installedManifest = JSON.parse(readFileSync(installedPackage, 'utf8')) as { main?: string; bin?: Record<string, string> };
        assert.ok(!('main' in installedManifest));
        assert.ok(installedManifest.bin?.rein?.includes('dist/bin.js'));

        writeFileSync(
            join(consumer, 'boot-check.mjs'),
            [
                "import { bootRein } from '@processmission/rein/dist/boot.js';",
                "import { createLiveAgent, selectModelPreset } from '@processmission/rein/dist/driver.js';",
                "import { createTerminal } from '@processmission/rein/dist/term.js';",
                "const home = new URL('./.home', import.meta.url).pathname;",
                "const cwd = new URL('./work', import.meta.url).pathname;",
                "const ctx = await bootRein({ cwd, home, terminal: createTerminal({ yes: true, isTTY: false }) });",
                "const presets = await ctx.agentPresets.list();",
                "const live = await createLiveAgent(ctx, selectModelPreset(ctx, {}));",
                "console.log('BOOT_OK ' + presets.map((p) => p.id).join(',') + ' ' + String(live.handle.agent.id));",
                'await live.handle.dispose();',
                'await ctx.fiber.dispose();',
                '',
            ].join('\n'),
        );
        const booted = run('node', ['boot-check.mjs'], consumer, { HOME: consumer, REIN_HOME: join(consumer, '.home') });
        assert.equal(booted.status, 0, `boot failed: ${booted.stderr}`);
        assert.match(booted.stdout, /BOOT_OK minimal/);
        assert.equal(manifest.main, undefined);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
