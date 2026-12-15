/**
 * Pure guards for periodic auto-save in the drawio board.
 *
 * The board hosts an async iframe editor and an async file switcher. Without an
 * immutable target snapshot tied to a monotonic document-session id, an
 * in-flight auto-save can read XML from the previous file and write it onto the
 * newly selected file, or overwrite an existing file while the new iframe is
 * still booting.
 *
 * @module dsh-drawio/client/autosave-guard
 */

import { diagramSavePath } from './blank-diagram.ts'

export type AutoSaveMode = 'editor' | 'source'

export interface AutoSaveTargetInput {
  mode: AutoSaveMode
  root: string
  selected: string | null
  drafting: boolean
  draftName: string
  imageDir: string
  editorOpen: boolean
  editorReady: boolean
  draftLoaded: boolean
  showSource: boolean
  /** Known workspace-relative paths; prevents a new draft from overwriting an existing file. */
  existingPaths?: ReadonlySet<string> | readonly string[]
}

export interface AutoSaveTarget {
  path: string
  wasNew: boolean
}

export interface AutoSaveSnapshot {
  sessionId: number
  editorNonce: number
  mode: AutoSaveMode
  root: string
  path: string
  wasNew: boolean
}

export interface AutoSaveLiveState {
  sessionId: number
  editorNonce: number
  root: string
  selected: string | null
  editorOpen: boolean
  showSource: boolean
}

function hasPath(existing: ReadonlySet<string> | readonly string[] | undefined, path: string): boolean {
  if (existing === undefined) return false
  return Array.isArray(existing) ? existing.includes(path) : (existing as ReadonlySet<string>).has(path)
}

/**
 * Decide which file (if any) a periodic auto-save tick may write to.
 *
 * - Existing files (`selected !== null`) ALWAYS lock to `selected` itself, never
 *   to `draftName`, so typing a new name or switching files cannot redirect an
 *   auto-save onto another file.
 * - Existing files in editor mode require `editorReady === true`, so an iframe
 *   that is still navigating or loading cannot overwrite a normal file with
 *   blank or stale canvas XML.
 * - Unsaved drafts (`selected === null`) refuse to auto-save onto a path that
 *   already exists in the workspace; overwriting requires an explicit manual Save.
 */
export function resolveAutoSaveTarget(input: AutoSaveTargetInput): AutoSaveTarget | null {
  if (input.root === '') return null
  if (input.mode === 'editor') {
    if (!input.editorOpen) return null
    if (input.selected === null && !input.drafting) return null
    if (input.drafting && !input.draftLoaded) return null
    if (!input.editorReady) return null
    if (input.selected !== null) {
      return { path: input.selected, wasNew: false }
    }
    const path = diagramSavePath(input.draftName, null, input.imageDir)
    if (hasPath(input.existingPaths, path)) return null
    return { path, wasNew: true }
  }
  if (input.editorOpen || !input.showSource || input.selected === null) return null
  return { path: input.selected, wasNew: false }
}

/**
 * Verify before writing to disk that the board is still on the exact same
 * document session, workspace root, iframe instance, and selected file as when
 * the auto-save tick began.
 */
export function isAutoSaveSnapshotValid(snapshot: AutoSaveSnapshot, current: AutoSaveLiveState): boolean {
  if (snapshot.sessionId !== current.sessionId) return false
  if (snapshot.root !== current.root) return false
  if (snapshot.mode === 'editor') {
    if (!current.editorOpen || snapshot.editorNonce !== current.editorNonce) return false
  } else {
    if (current.editorOpen || !current.showSource) return false
  }
  if (snapshot.wasNew) {
    return current.selected === null
  }
  return current.selected === snapshot.path
}

/**
 * Decide whether an exported XML string represents a real unsaved edit that
 * should be written by auto-save.
 */
export function shouldAutoSaveXml(input: {
  xml: string | null
  lastSavedXml: string
  baselineXml: string | null
  wasNew: boolean
  blankXml: string
}): boolean {
  if (input.xml === null || input.xml.trim() === '') return false
  if (input.xml === input.lastSavedXml) return false
  if (input.baselineXml !== null && input.xml === input.baselineXml) return false
  if (input.wasNew && input.xml === input.blankXml) return false
  return true
}

export interface ExternalChangeCheckInput {
  mtime: number | null
  lastKnownMtime: number | null
  localSaveInFlight: boolean
  pollSaveGen: number
  currentSaveGen: number
}

/**
 * Decide whether a polled file mtime warrants reading the file to check for an
 * external edit. Any local save in flight or completed since the poll began
 * invalidates the sample so our own writes can never trigger an external reload.
 */
export function shouldInspectExternalChange(input: ExternalChangeCheckInput): boolean {
  if (input.localSaveInFlight) return false
  if (input.pollSaveGen !== input.currentSaveGen) return false
  if (input.mtime === null || input.lastKnownMtime === null) return false
  return input.mtime > input.lastKnownMtime
}

/**
 * Confirm that disk XML genuinely differs from what this board last saved or
 * loaded, so mtime-only touches or our own writes never reload the editor.
 */
export function isExternalXmlDifferent(input: {
  diskXml: string
  lastSavedXml: string
  baselineXml: string | null
}): boolean {
  const disk = input.diskXml.trim()
  if (disk === '') return false
  if (disk === input.lastSavedXml.trim()) return false
  if (input.baselineXml !== null && disk === input.baselineXml.trim()) return false
  return true
}
