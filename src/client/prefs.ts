/**
 * Per-browser 画板 preferences.
 *
 * The only preference so far is whether agent drawing activity may reveal the
 * board. It has two layers, and the precedence is the point:
 *
 * 1. **The user's own toggle** (the board's toolbar button), persisted in
 *    `localStorage` — survives reloads, applies instantly, no host restart.
 * 2. **The host's `boardAutoOpen` config**, fetched once over
 *    `/dsh-drawio/config` — sets the default for a browser that never touched
 *    the toggle. Default is off: an unprompted panel that returns every time
 *    the agent touches a diagram fights the user who just closed it.
 *
 * The decision reads the store on every event instead of caching it, so a
 * toggle click takes effect for the very next diagram (no subscription
 * plumbing between the board's React tree and the SSE consumer).
 *
 * Pure module: the storage is injectable, so the node test suite exercises the
 * precedence without a DOM.
 *
 * @module dsh-drawio/client/prefs
 */

/** `localStorage` key holding the user's override ('on' / 'off'). */
export const AUTO_OPEN_STORAGE_KEY = 'dsh-drawio:board-auto-open'

/** `localStorage` key holding the last opened file per session / workspace root. */
export const LAST_OPENED_STORAGE_KEY = 'dsh-drawio:last-opened'

const MAX_STORED_ENTRIES = 100

/** The store subset this module needs (a `Storage`, or a test double). */
export interface PrefsStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

/** Scope identifying which board instance a remembered diagram belongs to. */
export interface LastOpenedScope {
  sessionId?: string
  root: string
}

interface StoredSessionFile {
  root: string
  path: string
}

interface LastOpenedStore {
  bySession: Record<string, StoredSessionFile>
  byRoot: Record<string, string>
}

/** The host's configured default, or undefined until `/dsh-drawio/config` answers. */
let hostAutoOpen: boolean | undefined

/** Record the host default (called once when the config route answers). */
export function setHostAutoOpen(value: boolean): void {
  hostAutoOpen = value
}

/** The host default as currently known (undefined before the fetch settles). */
export function hostAutoOpenDefault(): boolean | undefined {
  return hostAutoOpen
}

/** The page's `localStorage`, or undefined where there is none (SSR, tests). */
function defaultStorage(): PrefsStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    // Access can throw when storage is disabled by policy.
    return undefined
  }
}

/** The user's stored override: true / false / undefined when never set. */
export function storedAutoOpen(storage?: PrefsStorage): boolean | undefined {
  const store = storage ?? defaultStorage()
  if (store === undefined) return undefined
  try {
    const raw = store.getItem(AUTO_OPEN_STORAGE_KEY)
    if (raw === 'on') return true
    if (raw === 'off') return false
  } catch {
    // A broken store must not decide the policy.
  }
  return undefined
}

/**
 * Whether the board may reveal itself: the user's override when set, else the
 * host default, else off.
 */
export function autoOpenEnabled(storage?: PrefsStorage): boolean {
  return storedAutoOpen(storage) ?? hostAutoOpen ?? false
}

/** Persist the user's override (the toolbar toggle). */
export function storeAutoOpen(value: boolean, storage?: PrefsStorage): void {
  const store = storage ?? defaultStorage()
  if (store === undefined) return
  try {
    store.setItem(AUTO_OPEN_STORAGE_KEY, value ? 'on' : 'off')
  } catch {
    // Quota / private mode: the in-memory host default still applies.
  }
}

function emptyLastOpenedStore(): LastOpenedStore {
  return { bySession: {}, byRoot: {} }
}

function parseLastOpenedStore(raw: string | null): LastOpenedStore {
  if (raw === null || raw === '') return emptyLastOpenedStore()
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null) return emptyLastOpenedStore()
    const record = parsed as { bySession?: unknown; byRoot?: unknown }
    const bySession: Record<string, StoredSessionFile> = {}
    if (typeof record.bySession === 'object' && record.bySession !== null) {
      for (const [sid, entry] of Object.entries(record.bySession as Record<string, unknown>)) {
        if (sid === '' || typeof entry !== 'object' || entry === null) continue
        const item = entry as { root?: unknown; path?: unknown }
        if (typeof item.root === 'string' && item.root !== '' && typeof item.path === 'string' && item.path !== '') {
          bySession[sid] = { root: item.root, path: item.path }
        }
      }
    }
    const byRoot: Record<string, string> = {}
    if (typeof record.byRoot === 'object' && record.byRoot !== null) {
      for (const [root, path] of Object.entries(record.byRoot as Record<string, unknown>)) {
        if (root !== '' && typeof path === 'string' && path !== '') {
          byRoot[root] = path
        }
      }
    }
    return { bySession, byRoot }
  } catch {
    return emptyLastOpenedStore()
  }
}

function trimMap<T>(map: Record<string, T>, maxEntries: number): Record<string, T> {
  const keys = Object.keys(map)
  if (keys.length <= maxEntries) return map
  const trimmed: Record<string, T> = {}
  for (const key of keys.slice(keys.length - maxEntries)) {
    trimmed[key] = map[key]!
  }
  return trimmed
}

function loadLastOpenedStore(storage?: PrefsStorage | null): LastOpenedStore {
  const store = storage === undefined ? defaultStorage() : storage
  if (store === null || store === undefined) return emptyLastOpenedStore()
  try {
    return parseLastOpenedStore(store.getItem(LAST_OPENED_STORAGE_KEY))
  } catch {
    return emptyLastOpenedStore()
  }
}

function saveLastOpenedStore(data: LastOpenedStore, storage?: PrefsStorage | null): void {
  const store = storage === undefined ? defaultStorage() : storage
  if (store === null || store === undefined) return
  try {
    store.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify({
      bySession: trimMap(data.bySession, MAX_STORED_ENTRIES),
      byRoot: trimMap(data.byRoot, MAX_STORED_ENTRIES),
    }))
  } catch {
    // Quota / private mode: ignore persistence errors.
  }
}

/**
 * Read the last opened diagram path for a board scope.
 *
 * When `sessionId` is provided, only that session's entry for the same `root`
 * is returned so separate sessions in the same workspace do not bleed into
 * each other. Without `sessionId`, falls back to the per-root entry.
 */
export function readLastOpenedFile(scope: LastOpenedScope, storage?: PrefsStorage | null): string | null {
  if (scope.root === '') return null
  const data = loadLastOpenedStore(storage)
  if (typeof scope.sessionId === 'string' && scope.sessionId !== '') {
    const entry = data.bySession[scope.sessionId]
    if (entry !== undefined && entry.root === scope.root) return entry.path
    return null
  }
  return data.byRoot[scope.root] ?? null
}

/** Remember the last opened diagram path for this board scope. */
export function storeLastOpenedFile(
  scope: LastOpenedScope & { path: string },
  storage?: PrefsStorage | null,
): void {
  if (scope.root === '' || scope.path === '') return
  const data = loadLastOpenedStore(storage)
  if (typeof scope.sessionId === 'string' && scope.sessionId !== '') {
    delete data.bySession[scope.sessionId]
    data.bySession[scope.sessionId] = { root: scope.root, path: scope.path }
  }
  delete data.byRoot[scope.root]
  data.byRoot[scope.root] = scope.path
  saveLastOpenedStore(data, storage)
}

/**
 * Clear the remembered file for this board scope (e.g. when the file is
 * deleted or confirmed missing on disk). When `path` is supplied, only clears
 * entries matching that exact path.
 */
export function clearLastOpenedFile(
  scope: LastOpenedScope & { path?: string },
  storage?: PrefsStorage | null,
): void {
  if (scope.root === '') return
  const data = loadLastOpenedStore(storage)
  let changed = false
  if (typeof scope.sessionId === 'string' && scope.sessionId !== '') {
    const entry = data.bySession[scope.sessionId]
    if (entry !== undefined && entry.root === scope.root && (scope.path === undefined || entry.path === scope.path)) {
      delete data.bySession[scope.sessionId]
      changed = true
    }
  }
  const rootPath = data.byRoot[scope.root]
  if (rootPath !== undefined && (scope.path === undefined || rootPath === scope.path)) {
    delete data.byRoot[scope.root]
    changed = true
  }
  if (changed) saveLastOpenedStore(data, storage)
}
