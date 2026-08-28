import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ensureLayout, packageRoot, projectReinDir, reinHome, resolveConfigPath, sessionsRoot, tracesRoot, userPresetsRoot } from '../src/paths.ts';

test('reinHome defaults to ~/.rein and honors REIN_HOME', () => {
    delete process.env.REIN_HOME;
    assert.equal(reinHome(), join(homedir(), '.rein'));
    process.env.REIN_HOME = '/tmp/rein-home-test';
    assert.equal(reinHome(), '/tmp/rein-home-test');
    delete process.env.REIN_HOME;
});

test('explicit home and cwd win over process globals', () => {
    const savedHome = process.env.REIN_HOME;
    delete process.env.REIN_HOME; // no global home available
    try {
        const base = mkdtempSync(join(tmpdir(), 'rein-layout-'));
        const work = join(base, 'work');
        mkdirSync(work, { recursive: true });
        const layout = ensureLayout(work, join(base, 'home'));
        assert.equal(layout.home, join(base, 'home'));
        assert.equal(layout.projectRoot, null);
        assert.equal(layout.configPath, join(base, 'home', 'cordis.yml'));
        assert.deepEqual(layout.skillRoots, [
            join(base, 'home', 'skills'),
            join(homedir(), '.agents', 'skills'),
        ]);
        assert.equal(layout.sessions, join(base, 'home', 'sessions'), 'sessions must follow the supplied home');
        assert.equal(layout.traces, join(base, 'home', 'traces'), 'traces must follow the supplied home');
        assert.equal(sessionsRoot(work, join(base, 'home')), join(base, 'home', 'sessions'));
        // Relative config paths resolve against the supplied cwd, not process.cwd().
        assert.equal(resolveConfigPath('rel.yml', join(base, 'home'), work), join(work, 'rel.yml'));
        rmSync(base, { recursive: true, force: true });
    } finally {
        if (savedHome === undefined) delete process.env.REIN_HOME;
        else process.env.REIN_HOME = savedHome;
    }
});

test('an existing user-owned cordis.yml is never rewritten', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-legacy-template-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-legacy-work-'));
    try {
        const userConfig = '- id: custom\n  name: cordis:group\n  group: true\n  config: []\n# user-owned content must survive\n';
        writeFileSync(join(home, 'cordis.yml'), userConfig);
        ensureLayout(work, home);
        assert.equal(readFileSync(join(home, 'cordis.yml'), 'utf8'), userConfig, 'the user-owned configuration must be preserved verbatim');
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});

test('the rein home itself is never a project marker', () => {
    const base = mkdtempSync(join(tmpdir(), 'rein-home-marker-'));
    try {
        const home = join(base, '.rein');
        const work = join(base, 'work');
        mkdirSync(home, { recursive: true });
        mkdirSync(work, { recursive: true });
        // cwd sits beneath $HOME; the walk passes the freshly created
        // home/.rein but must not adopt it as a project.
        assert.equal(projectReinDir(work, home), null);
        assert.equal(sessionsRoot(work, home), join(home, 'sessions'));
        // A real project marker still wins.
        const project = join(work, 'sub');
        mkdirSync(join(project, '.rein'), { recursive: true });
        assert.equal(projectReinDir(project, home), join(project, '.rein'));
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('a project .rein symlink to the rein home is not a project marker', () => {
    const base = mkdtempSync(join(tmpdir(), 'rein-home-symlink-'));
    try {
        const home = join(base, '.rein');
        const work = join(base, 'work');
        mkdirSync(home, { recursive: true });
        mkdirSync(work, { recursive: true });
        symlinkSync(home, join(work, '.rein'));
        // Canonical identity, not lexical paths: the alias of the
        // rein home must never be adopted as a project layer.
        assert.equal(projectReinDir(work, home), null);
        assert.equal(sessionsRoot(work, home), join(home, 'sessions'));
        // A .rein symlink to a DIFFERENT directory is still a project.
        const real = join(base, 'real-project');
        const sub = join(work, 'sub');
        mkdirSync(join(real, '.rein'), { recursive: true });
        symlinkSync(real, sub);
        assert.equal(projectReinDir(sub, home), join(sub, '.rein'), 'a symlinked project directory must still be detected');
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('project detection walks up to the nearest .rein', () => {
    const base = mkdtempSync(join(tmpdir(), 'rein-paths-'));
    try {
        const project = join(base, 'a', 'b');
        mkdirSync(join(base, 'a', '.rein'), { recursive: true });
        mkdirSync(project, { recursive: true });
        assert.equal(projectReinDir(project), join(base, 'a', '.rein'));
        assert.equal(projectReinDir(join(base, 'outside')), null);
        assert.equal(sessionsRoot(project), join(base, 'a', '.rein', 'sessions'));
        assert.equal(tracesRoot(project), join(base, 'a', '.rein', 'traces'));
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('a .rein file is not a project configuration directory', () => {
    const base = mkdtempSync(join(tmpdir(), 'rein-path-file-'));
    const home = mkdtempSync(join(tmpdir(), 'rein-path-file-home-'));
    try {
        writeFileSync(join(base, '.rein'), 'not a directory\n');
        assert.equal(projectReinDir(base, home), null);
        assert.doesNotThrow(() => ensureLayout(base, home));
    } finally {
        rmSync(base, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
    }
});

test('ensureLayout initializes the template once and repairs the layout', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-home-'));
    const work = mkdtempSync(join(tmpdir(), 'rein-work-'));
    try {
        const layout = ensureLayout(work, home);
        assert.ok(existsSync(join(home, 'cordis.yml')));
        assert.ok(existsSync(join(home, 'settings.yaml')));
        assert.ok(existsSync(userPresetsRoot(home)));
        assert.ok(existsSync(join(home, 'skills')));
        assert.ok(existsSync(join(home, 'sessions')));
        assert.equal(layout.systemPresets, join(packageRoot, 'config', 'presets'));
        assert.equal(userPresetsRoot(home), join(home, '.agent-presets'));
        // Host plugins resolve through `cordis:` builtins, never through home
        // copies: the home carries only user-owned files.
        assert.ok(existsSync(join(packageRoot, 'dist', 'plugins', 'repl.js')));
        assert.ok(!existsSync(join(home, 'lib')));
        // A second run must not overwrite user edits to the template.
        writeFileSync(join(home, 'cordis.yml'), '# user edit\n');
        ensureLayout(work, home);
        assert.equal(readFileSync(join(home, 'cordis.yml'), 'utf8'), '# user edit\n');
    } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
    }
});

test('project layout creates .rein subdirectories', () => {
    const work = mkdtempSync(join(tmpdir(), 'rein-proj-'));
    const home = mkdtempSync(join(tmpdir(), 'rein-proj-home-'));
    try {
        mkdirSync(join(work, '.rein'), { recursive: true });
        const layout = ensureLayout(work, home);
        assert.ok(existsSync(join(work, '.rein', 'skills')));
        assert.ok(existsSync(join(work, '.rein', 'sessions')));
        assert.ok(existsSync(join(work, '.rein', 'traces')));
        assert.deepEqual(layout.skillRoots, [
            join(work, '.rein', 'skills'),
            join(home, 'skills'),
            join(homedir(), '.agents', 'skills'),
        ]);
        assert.equal(sessionsRoot(work), join(work, '.rein', 'sessions'));
    } finally {
        rmSync(work, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
    }
});

test('project .rein keeps skills and artifacts local while configuration stays global', () => {
    const work = mkdtempSync(join(tmpdir(), 'rein-project-config-'));
    const home = mkdtempSync(join(tmpdir(), 'rein-project-config-home-'));
    const project = join(work, '.rein');
    try {
        mkdirSync(project, { recursive: true });
        writeFileSync(join(project, 'cordis.yml'), '# project composition\n');
        writeFileSync(join(project, 'settings.yaml'), '# project settings\n');
        const layout = ensureLayout(work, home);
        assert.equal(layout.home, home);
        assert.equal(layout.projectRoot, project);
        assert.equal(layout.configPath, join(home, 'cordis.yml'));
        assert.deepEqual(layout.skillRoots, [
            join(project, 'skills'),
            join(home, 'skills'),
            join(homedir(), '.agents', 'skills'),
        ]);
        assert.equal(resolveConfigPath(null, home, work), join(home, 'cordis.yml'));
        assert.equal(resolveConfigPath('explicit.yml', home, work), join(work, 'explicit.yml'));
    } finally {
        rmSync(work, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
    }
});
