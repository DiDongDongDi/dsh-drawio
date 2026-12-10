/**
 * Absolute-path formatting and composer insertion for the Drawio board.
 *
 * @module dsh-drawio/client/quote-path
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { SESSION_SELECTION_KEY } from './workspace-root.ts'

interface OccurrenceLike {
  readonly start?: number
  readonly end?: number
}

interface InputSnapshotLike {
  readonly draft?: string
  readonly draftRev?: number
  readonly phase?: string
  readonly occurrences?: readonly OccurrenceLike[]
}

interface SessionInputLike {
  readonly state: { getSnapshot(): InputSnapshotLike }
  setDraft(text: string): void
}

interface ConversationLike {
  readonly input?: {
    for(actx: unknown): SessionInputLike
  }
}

interface SessionsLike {
  scope?(sessionId: string): unknown
}

/**
 * Join a workspace root and a relative (or already-absolute) file path into
 * a normalized absolute path.
 */
export function resolveAbsolutePath(root: string, filePath: string): string {
  const trimmed = filePath.trim()
  if (trimmed === '') return ''
  if (trimmed.startsWith('/') || trimmed.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed
  }
  const cleanRoot = root.replace(/[\\/]+$/, '')
  const cleanRel = trimmed.replace(/^[\\/]+/, '')
  if (cleanRoot === '') return cleanRel
  return `${cleanRoot}/${cleanRel}`
}

/**
 * Format an absolute path as a DSH `@` file mention.
 * Paths containing whitespace are wrapped in quotes: `@"/path/with space.drawio"`.
 */
export function formatPathMention(absolutePath: string): string {
  if (/\s/.test(absolutePath)) {
    return `@"${absolutePath.replace(/"/g, '\\"')}"`
  }
  return `@${absolutePath}`
}

function readCurrentSessionId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(SESSION_SELECTION_KEY)
    if (raw === null) return null
    const trimmed = raw.trim()
    if (trimmed === '') return null
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      const parsed = JSON.parse(trimmed) as unknown
      return typeof parsed === 'string' && parsed !== '' ? parsed : null
    }
    return trimmed
  } catch {
    return null
  }
}

function leadFor(draft: string): string {
  if (draft === '' || /\s$/.test(draft)) return ''
  return ' '
}

function appendText(draft: string, text: string): string {
  return `${draft}${leadFor(draft)}${text} `
}

/**
 * Append a path reference to the current session's composer draft.
 * Preserves existing reference/command chips when present by using
 * `slash/input-insert-text`.
 */
export function insertPathToComposer(ctx: ClientContext, absolutePath: string): boolean {
  const sessionId = readCurrentSessionId()
  if (sessionId === null) return false

  try {
    const sessions = (ctx as unknown as { sessions?: SessionsLike }).sessions
    const actx = sessions?.scope?.(sessionId)
    if (actx === undefined) return false

    const conversation = ctx.get('conversation' as never) as ConversationLike | undefined
    if (conversation?.input === undefined || typeof conversation.input.for !== 'function') return false

    const input = conversation.input.for(actx)
    const snapshot = input.state.getSnapshot()
    if (snapshot.phase === 'submitting' || snapshot.phase === 'sending' || snapshot.phase === 'frozen') {
      return false
    }

    const draft = snapshot.draft ?? ''
    const mention = formatPathMention(absolutePath)
    const occurrences = snapshot.occurrences ?? []
    const hasChips = occurrences.length > 0 || snapshot.phase === 'claimed'

    if (hasChips) {
      if (snapshot.draftRev === undefined) return false
      const at = draft.length
      const actxEmit = actx as { emit?: (name: string, payload: unknown) => void }
      if (typeof actxEmit.emit !== 'function') return false
      actxEmit.emit('slash/input-insert-text', {
        text: `${leadFor(draft)}${mention} `,
        span: { draftRev: snapshot.draftRev, start: at, end: at },
      })
      return input.state.getSnapshot().draftRev !== snapshot.draftRev
    }

    input.setDraft(appendText(draft, mention))
    return true
  } catch (error) {
    console.warn('[dsh-drawio] insertPathToComposer failed:', error)
    return false
  }
}
