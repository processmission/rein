/**
 * Boot the selected dsh composition with rein's endpoint facts.
 *
 * rein intentionally does not replace the dsh loader, shell, PTY, session, or
 * approval implementations. The only host preparation is supplying the
 * endpoint paths and the REPL plugin module URL. DSH_HOME is scoped to the
 * lifetime of this root so official dsh packages keep their local data under
 * the rein home instead of the user's default dsh home.
 *
 * @module rein/boot
 */

import { boot, installFailLoud } from '@deepseek-ai/dsh-app-boot';
import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureLayout, packageRoot, reinHome, resolveConfigPath } from './paths.js';
import { DATA_DIR, setDataDir } from './utils/paths.js';
import type { ReinTerminal } from './term.js';

/** Immutable endpoint facts exposed to dsh composition expressions. */
export interface ReinRuntime {
    readonly cwd: string;
    readonly home: string;
    readonly projectRoot: string | null;
    readonly configPath: string;
    readonly skillRoots: readonly string[];
    readonly sessionsRoot: string;
    readonly tracesRoot: string;
    readonly systemPresets: string;
}

export interface BootReinOptions {
    readonly cwd: string;
    readonly configFlag?: string | null;
    readonly home?: string;
    readonly terminal: ReinTerminal;
}

interface SavedEnvironment {
    readonly dshHome: string | undefined;
    readonly reinHome: string | undefined;
    readonly dataDir: string;
}

interface DataDirModule {
    readonly DATA_DIR: string;
    setDataDir(dir: string): void;
}

function restoreEnvironment(saved: SavedEnvironment): void {
    if (saved.dshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = saved.dshHome;
    if (saved.reinHome === undefined) delete process.env.REIN_HOME;
    else process.env.REIN_HOME = saved.reinHome;
    setDataDir(saved.dataDir);
}

let runtimeLease: (() => void) | null = null;

function acquireRuntimeLease(): () => void {
    if (runtimeLease !== null) throw new Error('rein: only one booted runtime is supported per process');
    let released = false;
    const release = (): void => {
        if (released) return;
        released = true;
        if (runtimeLease === release) runtimeLease = null;
    };
    runtimeLease = release;
    return release;
}

/**
 * Initialize the endpoint layout and boot one official dsh composition.
 *
 * The dsh home environment is an official dsh input, not a compatibility
 * channel: it is pointed at the rein home for this root and restored only
 * after the root is disposed. A CLI process owns one runtime at a time.
 */
export async function bootRein(options: BootReinOptions): Promise<Context> {
    const home = options.home ?? reinHome();
    const releaseRuntime = acquireRuntimeLease();
    let saved: SavedEnvironment | undefined;
    let distPaths: DataDirModule | undefined;
    let savedDistDataDir: string | undefined;
    let uninstallFailLoud: (() => void) | undefined;
    try {
        const layout = ensureLayout(options.cwd, home);
        const modulesUrl = pathToFileURL(join(packageRoot, 'node_modules')).href + '/';
        // Source-level tests boot the built plugin graph. Import its mutable
        // path state before changing REIN_HOME so sequential roots can restore
        // the same baseline in both module graphs.
        distPaths = await import(pathToFileURL(join(packageRoot, 'dist', 'utils', 'paths.js')).href) as DataDirModule;
        savedDistDataDir = distPaths.DATA_DIR;
        const configPath = options.configFlag === undefined || options.configFlag === null
            ? layout.configPath
            : resolveConfigPath(options.configFlag, home, options.cwd);
        const facts: ReinRuntime = Object.freeze({
            cwd: options.cwd,
            home: layout.home,
            projectRoot: layout.projectRoot,
            configPath,
            skillRoots: layout.skillRoots,
            sessionsRoot: layout.sessions,
            tracesRoot: layout.traces,
            systemPresets: layout.systemPresets,
        });
        saved = { dshHome: process.env.DSH_HOME, reinHome: process.env.REIN_HOME, dataDir: DATA_DIR };
        process.env.DSH_HOME = facts.home;
        // The loader imports the built REPL module while source-level tests
        // may call bootRein from TypeScript. Bind both module graphs to the
        // same explicit home for this process lifetime.
        process.env.REIN_HOME = facts.home;
        setDataDir(facts.home);
        distPaths.setDataDir(facts.home);
        const prepare = async (ctx: Context): Promise<void> => {
            ctx.provide('reinRuntime', facts);
            ctx.provide('reinTerminal', options.terminal);
            const loader = ctx.get('loader');
            if (loader !== undefined) {
                loader.builtins['rein-repl'] = await import(pathToFileURL(join(packageRoot, 'dist', 'plugins', 'repl.js')).href);
                loader.builtins['rein-workspaces'] = await import(pathToFileURL(join(packageRoot, 'dist', 'dsh-adapter', 'workspaces.js')).href);
                loader.builtins['rein-command-trees'] = await import(pathToFileURL(join(packageRoot, 'dist', 'dsh-adapter', 'command-trees.js')).href);
                loader.builtins['rein-settings-sections'] = await import(pathToFileURL(join(packageRoot, 'dist', 'dsh-adapter', 'settings-sections.js')).href);
                loader.builtins['rein-scenes'] = await import(pathToFileURL(join(packageRoot, 'dist', 'dsh-adapter', 'scenes.js')).href);
                loader.builtins['rein-extensions'] = await import(pathToFileURL(join(packageRoot, 'dist', 'dsh-adapter', 'extensions.js')).href);
            }
        };
        uninstallFailLoud = installFailLoud('rein');
        const root = await boot('rein', configPath, [], prepare, modulesUrl);
        root.effect(() => () => {
            uninstallFailLoud?.();
            if (saved !== undefined) restoreEnvironment(saved);
            if (distPaths !== undefined && savedDistDataDir !== undefined) distPaths.setDataDir(savedDistDataDir);
            releaseRuntime();
        });
        return root;
    } catch (error) {
        uninstallFailLoud?.();
        if (saved !== undefined) restoreEnvironment(saved);
        if (distPaths !== undefined && savedDistDataDir !== undefined) distPaths.setDataDir(savedDistDataDir);
        releaseRuntime();
        throw error;
    }
}
