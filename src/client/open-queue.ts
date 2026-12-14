/**
 * Open-path hand-off between the SSE activity subscription (index.ts) and
 * the board (BoardView). The host replays recent activity right after the
 * SSE handshake — which can finish BEFORE the board React tree has mounted
 * (and before a workspace root is selected), so a plain window event would
 * be lost. The queue survives that race: entries are kept until the board
 * drains them. Live events after mount are delivered through listeners.
 *
 * An entry carries the workspace root the activity was attributed to. The
 * host watches EVERY registered workspace, so the replay can name a diagram
 * from a project the user is not looking at; the board compares the root
 * before opening a path, otherwise a session switch leaves it reporting
 * "not-found" for a file that was never in that workspace.
 *
 * @module dsh-drawio/client/open-queue
 */

/** One file the board should show. */
export interface OpenTarget {
  /** Workspace-relative (or as-passed) path the agent touched. */
  path: string
  /** Workspace root the activity came from; undefined on hosts that omit it. */
  root?: string
  /** Session id the activity came from; undefined when unknown (e.g. fs poll). */
  sessionId?: string
  /**
   * Open the official editor after the file loads. Set for the markdown
   * preview hand-off; agent activity leaves it unset so a drawing does not
   * steal the editor out from under the user.
   */
  edit?: boolean
}

const queue: OpenTarget[] = []
const listeners = new Set<(target: OpenTarget) => void>()

/**
 * Remember (and notify) a file to open.
 * @param edit - also open the official editor (markdown image preview).
 * @param sessionId - owning session id, when known.
 */
export function queueOpenPath(path: string, root?: string, edit = false, sessionId?: string): void {
  const target: OpenTarget = { path }
  if (typeof root === 'string' && root !== '') target.root = root
  if (typeof sessionId === 'string' && sessionId !== '') target.sessionId = sessionId
  if (edit) target.edit = true
  queue.push(target)
  if (queue.length > 20) queue.shift()
  for (const listener of listeners) {
    try {
      listener(target)
    } catch {
      // A listener must never break the broadcast loop.
    }
  }
}

/**
 * Take queued targets (oldest first). When a predicate is provided, only
 * matching targets are removed and returned so other sessions keep theirs.
 */
export function drainOpenPaths(predicate?: (target: OpenTarget) => boolean): OpenTarget[] {
  if (predicate === undefined) return queue.splice(0)
  const matched: OpenTarget[] = []
  for (let i = 0; i < queue.length; ) {
    const entry = queue[i]!
    if (predicate(entry)) {
      matched.push(entry)
      queue.splice(i, 1)
    } else {
      i += 1
    }
  }
  return matched
}

/** React to live open-path events (returns the disposer). */
export function subscribeOpenPath(listener: (target: OpenTarget) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
