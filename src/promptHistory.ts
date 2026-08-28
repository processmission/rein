/**
 * Private, workspace-scoped history for accepted REPL input.
 *
 * This store is intentionally separate from dsh session persistence: it feeds
 * readline's Up/Ctrl+P editor history and never becomes Agent context. Records
 * are append-only JSONL so multiple endpoint processes can safely append to the
 * same user file without a rein-owned database or migration layer.
 *
 * @module rein/promptHistory
 */

import {
    closeSync,
    constants,
    fchmodSync,
    fstatSync,
    fsyncSync,
    lstatSync,
    openSync,
    readSync,
    realpathSync,
    statSync,
    writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const SCHEMA_VERSION = 1;
const HISTORY_FILE = 'history.jsonl';
const MAX_ENTRIES = 500;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

interface HistoryRecord {
    readonly schemaVersion: 1;
    readonly timestampMs: number;
    readonly workspace: string;
    readonly text: string;
}

export interface LoadedPromptHistory {
    /** Newest entry first, as expected by Node readline. */
    readonly entries: readonly string[];
    readonly warning?: string;
}

export interface PromptHistoryAppend {
    readonly kind: 'appended' | 'duplicate' | 'skipped';
    readonly warning?: string;
}

function workspaceIdentity(workspace: string): string {
    try {
        return realpathSync(workspace);
    } catch {
        return resolve(workspace);
    }
}

function isHistoryRecord(value: unknown): value is HistoryRecord {
    if (typeof value !== 'object' || value === null) return false;
    const record = value as Partial<HistoryRecord>;
    return record.schemaVersion === SCHEMA_VERSION
        && typeof record.timestampMs === 'number'
        && Number.isFinite(record.timestampMs)
        && typeof record.workspace === 'string'
        && typeof record.text === 'string';
}

function readTail(path: string): string {
    const size = statSync(path).size;
    if (size === 0) return '';
    const length = Math.min(size, MAX_SCAN_BYTES);
    const offset = size - length;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const buffer = Buffer.allocUnsafe(length);
        let read = 0;
        while (read < length) {
            const count = readSync(fd, buffer, read, length - read, offset + read);
            if (count === 0) break;
            read += count;
        }
        let text = buffer.subarray(0, read).toString('utf8');
        // A bounded tail may begin in the middle of a JSON record or UTF-8
        // sequence. Discard that first fragment and parse complete lines only.
        if (offset > 0) {
            const newline = text.indexOf('\n');
            text = newline < 0 ? '' : text.slice(newline + 1);
        }
        return text;
    } finally {
        closeSync(fd);
    }
}

function assertSafeHistoryFile(path: string): void {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('history path is not a regular file');
    }
}

/** Append-only prompt-history store rooted at the active rein home. */
export class PromptHistoryStore {
    readonly path: string;
    private readonly latestByWorkspace = new Map<string, string>();

    constructor(home: string) {
        this.path = join(home, HISTORY_FILE);
    }

    load(workspace: string): LoadedPromptHistory {
        const identity = workspaceIdentity(workspace);
        try {
            assertSafeHistoryFile(this.path);
            const accepted: string[] = [];
            for (const line of readTail(this.path).split('\n')) {
                if (line === '') continue;
                let parsed: unknown;
                try {
                    parsed = JSON.parse(line);
                } catch {
                    continue;
                }
                if (!isHistoryRecord(parsed) || parsed.workspace !== identity || parsed.text.trim() === '') continue;
                if (accepted.at(-1) === parsed.text) continue;
                accepted.push(parsed.text);
            }
            const entries = accepted.slice(-MAX_ENTRIES).reverse();
            if (entries[0] !== undefined) this.latestByWorkspace.set(identity, entries[0]);
            return { entries };
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') return { entries: [] };
            return {
                entries: [],
                warning: `could not read ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
            };
        }
    }

    append(workspace: string, text: string): PromptHistoryAppend {
        if (text.trim() === '') return { kind: 'skipped' };
        const identity = workspaceIdentity(workspace);
        if (this.latestByWorkspace.get(identity) === text) return { kind: 'duplicate' };
        const record: HistoryRecord = {
            schemaVersion: SCHEMA_VERSION,
            timestampMs: Date.now(),
            workspace: identity,
            text,
        };
        const line = `${JSON.stringify(record)}\n`;
        if (Buffer.byteLength(line) > MAX_RECORD_BYTES) {
            return { kind: 'skipped', warning: 'input was too large to save in prompt history' };
        }
        let fd: number | undefined;
        try {
            try {
                assertSafeHistoryFile(this.path);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
            fd = openSync(
                this.path,
                constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
                0o600,
            );
            if (!fstatSync(fd).isFile()) throw new Error('history path is not a regular file');
            fchmodSync(fd, 0o600);
            const bytes = Buffer.byteLength(line);
            if (writeSync(fd, line) !== bytes) throw new Error('prompt history write was incomplete');
            fsyncSync(fd);
            this.latestByWorkspace.set(identity, text);
            return { kind: 'appended' };
        } catch (error) {
            return {
                kind: 'skipped',
                warning: `could not append ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
            };
        } finally {
            if (fd !== undefined) closeSync(fd);
        }
    }
}
