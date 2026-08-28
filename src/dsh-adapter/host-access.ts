/**
 * Public Cordis lifecycle helpers for the retained extension registries.
 *
 * The source TUI used an internal Fiber/runner instrumentation layer to
 * enforce its full-screen admission protocol. A REPL does not need to patch
 * Cordis internals: extension registration is scoped by the public context
 * effect lifecycle and all execution remains in dsh's own services.
 */

import { Context } from '@deepseek-ai/cordis'

const CORDIS_ORIGINAL = Symbol.for('cordis.original')

export function withHostRootCapability<T>(callback: () => T): T {
    return callback()
}

export function concreteService<T extends object>(service: T): T {
    let current = service
    const seen = new Set<object>()
    while (!seen.has(current)) {
        seen.add(current)
        const original = (current as Record<PropertyKey, unknown>)[CORDIS_ORIGINAL]
        if (typeof original !== 'object' || original === null || original === current) break
        current = original as T
    }
    return current
}

export function bindCallerEffect(
    ctx: Context,
    disposer: () => unknown,
    onRegistered?: (cleanup: () => unknown) => void,
): boolean {
    const effect = (ctx as unknown as { effect?: (setup: () => () => unknown, label?: string) => unknown }).effect
    if (typeof effect !== 'function') {
        disposer()
        return false
    }
    try {
        const cleanup = effect.call(ctx, () => () => { disposer() })
        if (typeof cleanup === 'function') onRegistered?.(cleanup as () => unknown)
        return true
    } catch {
        disposer()
        return false
    }
}

export function activationFiber(ctx: Context): object | undefined {
    try {
        const fiber = (ctx as unknown as { fiber?: unknown }).fiber
        return typeof fiber === 'object' && fiber !== null ? fiber : undefined
    } catch {
        return undefined
    }
}

export function activationContext(ctx: Context): Context | undefined {
    return Context.is(ctx) ? ctx : undefined
}

export function compositionRoot(ctx: Context): Context {
    try {
        const root = (ctx as unknown as { root?: unknown }).root
        if (Context.is(root)) return root
    } catch {
        // Use the supplied context for minimal embedders.
    }
    return ctx
}

export function serviceCompositionRoot(service: object): Context | undefined {
    const owner = (concreteService(service) as { ctx?: unknown }).ctx
    return Context.is(owner) ? compositionRoot(owner) : undefined
}

export function assertCallerContext(caller: Context, target: Context, capability: string, service?: object): void {
    void service
    if (!Context.is(caller) || !Context.is(target)) throw new Error(`dsh: ${capability} requires a Cordis context`)
}

/** Public-context fallback used by extension registries in the REPL host. */
export function requirePluginCaller(caller: Context, capability: string, service?: object): Context {
    void service
    if (!Context.is(caller)) throw new Error(`dsh: ${capability} requires a Cordis context`)
    return caller
}
