import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PromptHistoryStore } from '../src/promptHistory.ts';

test('prompt history is private, append-only, deduplicated, and workspace scoped', () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-history-home-'));
    const workspaceA = join(home, 'workspace-a');
    const workspaceB = join(home, 'workspace-b');
    mkdirSync(workspaceA);
    mkdirSync(workspaceB);
    try {
        const store = new PromptHistoryStore(home);
        assert.deepEqual(store.load(workspaceA), { entries: [] });
        assert.equal(store.append(workspaceA, 'first').kind, 'appended');
        assert.equal(store.append(workspaceA, 'first').kind, 'duplicate');
        assert.equal(store.append(workspaceB, 'other workspace').kind, 'appended');
        assert.equal(store.append(workspaceA, 'line one\nline two').kind, 'appended');

        const records = readFileSync(store.path, 'utf8').trimEnd().split('\n');
        assert.equal(records.length, 3, 'duplicate input must not append another record');
        assert.equal(statSync(store.path).mode & 0o777, 0o600);

        const restarted = new PromptHistoryStore(home);
        assert.deepEqual(restarted.load(workspaceA).entries, ['line one\nline two', 'first']);
        assert.deepEqual(restarted.load(workspaceB).entries, ['other workspace']);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
