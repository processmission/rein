/**
 * rein on-disk layout: `~/.rein` (user) and `<project>/.rein` (per-project).
 *
 * Hard constraint (AGENTS.md): never touch the dsh profile mechanism or the
 * default `~/.dsh`. boot may point the official dsh home input at this explicit
 * rein home; every path below remains owned by rein.
 *
 * Project detection walks up from the invocation directory for the nearest
 * `.rein` directory. Project skills, sessions, and traces live there; dsh's
 * user-global files retain their original names under `~/.rein`.
 *
 * @module rein/paths
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REIN_DIR = '.rein';

/** Package root: this module lives at dist/paths.js. */
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** User-level rein home (`~/.rein`; `REIN_HOME` overrides for tests/relocation). */
export function reinHome(): string {
    return process.env.REIN_HOME ?? join(homedir(), REIN_DIR);
}

/**
 * Canonical filesystem identity for a path: symlinks resolved to the file
 * they designate. Paths that do not exist yet fall back to their resolved
 * lexical form — a not-yet-created directory can never alias anything.
 */
function canonicalIdentity(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        return path;
    }
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

/**
 * Default resolution base for {@link resolveConfigPath} outside a booted
 * runtime: the process cwd (a booted runtime always passes its own cwd).
 */

/** dsh's original user-preset directory under the relocated Harness home. */
export function userPresetsRoot(home: string = reinHome()): string {
    return join(home, '.agent-presets');
}

/**
 * Nearest ancestor of `cwd` (inclusive) that contains a `.rein` entry.
 * Returns the `.rein` directory itself, or `null` when no project claims the
 * cwd. The rein HOME itself is never a project marker: running from a
 * directory beneath `$HOME` must not mistake the freshly created
 * `$HOME/.rein` for a project, or home and project artifact roots collapse
 * into one path registered twice.
 */
export function projectReinDir(cwd: string, home: string = reinHome()): string | null {
    const canonicalHome = canonicalIdentity(resolve(home));
    let dir = resolve(cwd);
    for (;;) {
        const candidate = join(dir, REIN_DIR);
        // Compare canonical filesystem identities, not lexical paths:
        // a project `.rein` symlink to the rein home must never be adopted
        // as a project layer — home and project artifact roots would collapse
        // into one path registered twice.
        if (isDirectory(candidate) && canonicalIdentity(candidate) !== canonicalHome) return candidate;
        const parent = dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

/** Session-log root for the given working directory and explicit home. */
export function sessionsRoot(cwd: string, home: string = reinHome()): string {
    return join(projectReinDir(cwd, home) ?? home, 'sessions');
}

/** Trace-export root for the given working directory and explicit home. */
export function tracesRoot(cwd: string, home: string = reinHome()): string {
    return join(projectReinDir(cwd, home) ?? home, 'traces');
}

export interface Layout {
    readonly home: string;
    readonly projectRoot: string | null;
    readonly configPath: string;
    readonly systemPresets: string;
    readonly skillRoots: readonly string[];
    readonly sessions: string;
    readonly traces: string;
}

/**
 * First-run template initialization plus per-run idempotent repair:
 * - `~/.rein/cordis.yml` — the composition template, copied from the shipped
 *   `config/rein.cordis.yml` when absent (the template is loadable as-is; it
 *   reads the `reinRuntime` facts supplied by boot).
 * - `~/.rein/settings.yaml` — a comment-only skeleton; factory defaults are
 *   inherited, never copied into the file.
 * - dsh's global directory skeleton:
 *   `~/.rein/{.agent-presets,skills,sessions,traces}`.
 * - project-local `<project>/.rein/{skills,sessions,traces}`.
 * The REPL plugin is referenced by a stable `cordis:` loader builtin registered
 * at boot, so no host code needs to be copied or linked under the home
 * directory.
 */
export function ensureLayout(cwd: string, home: string = reinHome()): Layout {
    const configPath = join(home, 'cordis.yml');
    // First-run initialization only: an existing cordis.yml is user-owned
    // and never rewritten, whatever it contains.
    if (!existsSync(configPath)) {
        mkdirSync(home, { recursive: true });
        writeFileSync(configPath, readFileSync(join(packageRoot, 'config', 'rein.cordis.yml'), 'utf8'));
    }
    const settingsPath = join(home, 'settings.yaml');
    if (!existsSync(settingsPath)) {
        mkdirSync(home, { recursive: true });
        writeFileSync(
            settingsPath,
            [
                '# rein settings. Sections below override composition defaults; omitted keys',
                '# inherit the factory defaults, so keep this file minimal.',
                '#',
                '# agent-presets:',
                '#   default: minimal',
                '#',
                '# agent-default-model:',
                '#   provider: deepseek-official',
                '#   model: deepseek-v4-flash',
                '',
            ].join('\n'),
            { mode: 0o600 },
        );
    }
    for (const dir of [userPresetsRoot(home), join(home, 'skills'), join(home, 'sessions'), join(home, 'traces')]) {
        mkdirSync(dir, { recursive: true });
    }
    const projectRoot = projectReinDir(cwd, home);
    if (projectRoot) {
        for (const dir of [join(projectRoot, 'skills'), join(projectRoot, 'sessions'), join(projectRoot, 'traces')]) {
            mkdirSync(dir, { recursive: true });
        }
    }
    const systemPresets = join(packageRoot, 'config', 'presets');
    const skillRoots = Object.freeze([
        ...(projectRoot === null ? [] : [join(projectRoot, 'skills')]),
        join(home, 'skills'),
        join(homedir(), '.agents', 'skills'),
    ]);
    return {
        home,
        projectRoot,
        configPath,
        systemPresets,
        skillRoots,
        sessions: sessionsRoot(cwd, home),
        traces: tracesRoot(cwd, home),
    };
}


/** Resolve an explicit config against cwd; otherwise use the global composition. */
export function resolveConfigPath(flag: string | null, home: string = reinHome(), cwd: string = process.cwd()): string {
    if (!flag) return join(home, 'cordis.yml');
    return isAbsolute(flag) ? flag : resolve(cwd, flag);
}

export { packageRoot };
