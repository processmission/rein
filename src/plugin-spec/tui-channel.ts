import type { ProtocolDefinition } from '@dsh-std/core'

/** Minimal textual-front-door declaration for the retained extension seam. */
export const tuiChannelDefinition: ProtocolDefinition = Object.freeze({
    apiVersion: 'tui.dsh/v1alpha1',
    kind: 'Channel',
    validateRequirement(value: unknown): undefined {
        if (value !== undefined) throw new TypeError('Channel requirement does not accept a spec')
        return undefined
    },
    validateSupport(value: unknown): { mode: 'repl' } {
        if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) {
            throw new TypeError('Channel support must be an object')
        }
        return { mode: 'repl' }
    },
    negotiate(input: { supports: readonly { participant: string }[] }) {
        const providers = [...new Set(input.supports.map((row: { participant: string }) => row.participant))].sort()
        return { agreement: { mode: 'repl', providers }, issues: [] }
    },
})
