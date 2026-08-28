/**
 * Shared preference root for the retained dsh-TUI domain adapters.
 *
 * The original front door had a migration-oriented path module. rein has one
 * explicit data root and deliberately has no profile or compatibility layer,
 * so the adapters resolve all preference state below `~/.rein` (or the test
 * override) directly.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

export function homeDir(): string {
    return homedir() || process.env.USERPROFILE || process.env.HOME || ''
}

export let DATA_DIR = process.env.REIN_HOME ?? join(homeDir(), '.rein')

/** Bind the adapter preference root to the active booted rein runtime. */
export function setDataDir(dir: string): void {
    DATA_DIR = dir
}
