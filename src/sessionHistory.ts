/**
 * Small rein-owned launcher state used by the line-oriented front door.
 * Session records themselves remain owned by dsh-session-persistence-jsonl;
 * this file only stores a resume hint and an MRU timestamp map under the
 * active `.rein` home.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from './utils/paths.js'

function dataDir(): string {
    return DATA_DIR
}

function file(name: string): string {
    return join(dataDir(), name)
}

function ensureDir(): void {
    mkdirSync(dataDir(), { recursive: true })
}

export function writeResumeTarget(sessionId: string): void {
    ensureDir()
    writeFileSync(file('resume.txt'), sessionId, { mode: 0o600 })
}

export function clearResumeTarget(): void {
    try {
        writeFileSync(file('resume.txt'), '', { mode: 0o600 })
    } catch {
        // A resume hint is optional state and must not break the session.
    }
}

export function readResumeTarget(): string | undefined {
    try {
        const value = readFileSync(file('resume.txt'), 'utf8').trim()
        return value === '' ? undefined : value
    } catch {
        return undefined
    }
}

export function resumeTargetFromArgv(argv: readonly string[]): string | undefined {
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]
        if (arg === '--resume' || arg === '-c' || arg === '--continue' || arg.startsWith('--resume=')) {
            let value = arg.startsWith('--resume=') ? arg.slice('--resume='.length).trim() : ''
            if (value === '' && arg === '--resume' && argv[index + 1] !== undefined && !argv[index + 1].startsWith('-')) {
                value = argv[index + 1].trim()
                index += 1
            }
            return value === '' ? readResumeTarget() : value
        }
    }
    return undefined
}

export function readLastUsed(): Readonly<Record<string, number>> {
    try {
        const value: unknown = JSON.parse(readFileSync(file('last-used.json'), 'utf8'))
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
        const result: Record<string, number> = {}
        for (const [id, timestamp] of Object.entries(value)) {
            if (typeof timestamp === 'number' && Number.isFinite(timestamp)) result[id] = timestamp
        }
        return result
    } catch {
        return {}
    }
}

export function touchSession(sessionId: string): void {
    try {
        ensureDir()
        writeFileSync(file('last-used.json'), JSON.stringify({ ...readLastUsed(), [sessionId]: Date.now() }), { mode: 0o600 })
    } catch {
        // MRU ordering is optional state.
    }
}

export function forgetSession(sessionId: string): void {
    try {
        const entries = { ...readLastUsed() }
        if (!(sessionId in entries)) return
        delete entries[sessionId]
        ensureDir()
        writeFileSync(file('last-used.json'), JSON.stringify(entries), { mode: 0o600 })
    } catch {
        // Stale MRU state is harmless.
    }
}
