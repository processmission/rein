/**
 * Persisted-session metadata — the adapter-side barrel.
 *
 * This directory is the only part of the session browser allowed to know how
 * sessions are stored: the persistence service's shape, the log's frame
 * container, the header's lineage fields. The browser screen and its
 * components are pure UI over the types re-exported here and never touch a
 * session log directly, which is what `verify-adapter-boundary` enforces.
 *
 * @module rein/dsh-adapter/sessions
 */

export { classify, readHeader, type RawSessionHeader } from './header.js'

export { listSummaries, locateSession, previewFromPersistence, type SessionSource } from './list.js'

export type {
  PreviewEntry,
  SessionDigest,
  SessionKind,
  SessionSummary,
  SessionTitle,
  TitleSource,
} from './types.js'
