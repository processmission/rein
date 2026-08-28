/**
 * Session listing over the official dsh persistence seam.
 *
 * The former TUI implementation had a second filesystem reader so it could
 * support older log layouts. rein deliberately delegates listing and loading
 * to `ctx.sessionPersistence`; this keeps one format owner and makes the
 * adapter follow the selected dsh backend.
 */

import { basename } from 'node:path'
import { SessionId, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { readLastUsed } from '../../sessionHistory.js'
import { classify, readHeader, type RawSessionHeader } from './header.js'
import type { PreviewEntry, SessionSummary, SessionTitle } from './types.js'

export interface SessionSource {
    listSnapshots?: (signal?: AbortSignal) => Promise<readonly unknown[]>
    list?: (signal?: AbortSignal) => Promise<readonly unknown[]>
    inspect?: (id: SessionId, signal?: AbortSignal) => Promise<{ meta: SessionHeader; events: readonly SessionEvent[] }>
    load?: (id: SessionId) => Promise<{ meta: SessionHeader; events: readonly SessionEvent[] }>
    locate?: (meta: unknown) => unknown
}

interface Listed {
    header: RawSessionHeader
    raw: unknown
    updatedAt: number
}

function timestamp(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string') {
        const parsed = Date.parse(value)
        return Number.isFinite(parsed) ? parsed : undefined
    }
    return undefined
}

async function enumerate(source: SessionSource, signal?: AbortSignal): Promise<Listed[]> {
    if (typeof source.listSnapshots === 'function') {
        const snapshots = await source.listSnapshots(signal)
        return snapshots.flatMap((value): Listed[] => {
            if (value === null || typeof value !== 'object') return []
            const record = value as Record<string, unknown>
            const raw = record.header
            const header = readHeader(raw)
            if (header === undefined) return []
            const revision = record.revision
            return [{ header, raw, updatedAt: timestamp(revision) ?? header.createdAt ?? 0 }]
        })
    }
    if (typeof source.list === 'function') {
        const headers = await source.list(signal)
        return headers.flatMap((raw): Listed[] => {
            const header = readHeader(raw)
            return header === undefined ? [] : [{ header, raw, updatedAt: header.createdAt ?? 0 }]
        })
    }
    return []
}

function eventText(event: SessionEvent): string | undefined {
    if (event.type === 'user/message') {
        if (event.data.source.kind !== 'user') return undefined
        return event.data.content
            .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
            .map(block => block.text)
            .join('')
            .trim() || undefined
    }
    if (event.type === 'assistant/message') {
        return event.data.message.content
            .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
            .map(block => block.text)
            .join('')
            .trim() || undefined
    }
    return undefined
}

function titleFromEvents(events: readonly SessionEvent[], cwd: string, id: string): { title: SessionTitle; hasPrompt: boolean; model?: string } {
    let title: SessionTitle | undefined
    let firstPrompt: string | undefined
    let model: string | undefined
    for (const event of events) {
        if (event.type === 'session/title') {
            title = { text: event.data.title, source: event.data.source.kind === 'user' ? 'renamed' : 'auto' }
        } else if (event.type === 'request/context') {
            model = event.data.model
        } else if (firstPrompt === undefined && event.type === 'user/message' && event.data.source.kind === 'user') {
            firstPrompt = eventText(event)
        }
    }
    return {
        title: title ?? (firstPrompt === undefined
            ? { text: basename(cwd) || id.slice(0, 8), source: 'fallback' }
            : { text: firstPrompt.slice(0, 120), source: 'prompt' }),
        hasPrompt: firstPrompt !== undefined,
        ...(model === undefined ? {} : { model }),
    }
}

export async function listSummaries(source: SessionSource, signal?: AbortSignal): Promise<readonly SessionSummary[]> {
    let listed: Listed[]
    try {
        listed = await enumerate(source, signal)
    } catch {
        return []
    }
    const lastUsed = readLastUsed()
    const children = new Map<string, number>()
    for (const entry of listed) {
        if (entry.header.origin !== 'subagent' || entry.header.parentSession === undefined) continue
        children.set(entry.header.parentSession, (children.get(entry.header.parentSession) ?? 0) + 1)
    }
    const summaries = await Promise.all(listed.map(async ({ header, updatedAt }) => {
        let derived = titleFromEvents([], header.cwd ?? '', header.id)
        const inspect = source.inspect
        if (inspect !== undefined) {
            try {
                const view = await inspect(SessionId(header.id), signal)
                derived = titleFromEvents(view.events, header.cwd ?? '', header.id)
                updatedAt = Math.max(updatedAt, view.events.at(-1)?.time ?? 0)
            } catch {
                // Metadata-only listing remains useful when a log is busy.
            }
        }
        return {
            id: header.id,
            kind: classify(header),
            title: derived.title,
            cwd: header.cwd ?? '',
            createdAt: header.createdAt ?? 0,
            updatedAt: Math.max(updatedAt, lastUsed[header.id] ?? 0),
            bytes: undefined,
            hasPrompt: derived.hasPrompt,
            agentPreset: header.agentPreset,
            model: derived.model,
            label: undefined,
            branch: undefined,
            childCount: children.get(header.id) ?? 0,
        } satisfies SessionSummary
    }))
    return summaries.sort((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt || left.id.localeCompare(right.id))
}

/** The JSONL backend is the artifact locator; callers that need a preview use inspect/load. */
export async function locateSession(_source: SessionSource, _sessionId: string, _signal?: AbortSignal): Promise<string | undefined> {
    return undefined
}

export async function previewFromPersistence(source: SessionSource, sessionId: string, limit: number): Promise<readonly PreviewEntry[]> {
    const reader = source.inspect ?? source.load
    if (reader === undefined) return []
    try {
        const view = await reader(SessionId(sessionId))
        const entries = view.events.flatMap((event): PreviewEntry[] => {
            const text = eventText(event)
            if (text === undefined) return []
            if (event.type === 'user/message') return [{ role: 'user', text: text.slice(0, 400), at: event.time }]
            if (event.type === 'assistant/message') return [{ role: 'assistant', text: text.slice(0, 400), at: event.time }]
            return []
        })
        return entries.slice(-limit)
    } catch {
        return []
    }
}
