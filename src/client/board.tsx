/**
 * The 画板 view: workspace diagram file list + XML editor + live SVG preview
 * (the shared zero-dependency translator runs right in the browser), with
 * save-to-workspace, PNG export and SVG copy.
 *
 * @module dsh-drawio/client/board
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { JSX } from 'react'
import type { DrawioRemote } from './api.ts'
import type { ListEntry } from '../protocol.ts'
import { diagramToSvg, parseDiagrams } from '../translate.ts'
import { isAutoSaveSnapshotValid, resolveAutoSaveTarget, shouldAutoSaveXml, type AutoSaveSnapshot } from './autosave-guard.ts'
import { BLANK_DIAGRAM_XML, diagramSavePath, draftLoadStep, drawioEditorUrl } from './blank-diagram.ts'
import { diagramXmlForBoard, svgTextFromExport } from './embedded-svg.ts'
import { t } from './i18n.ts'
import { drainOpenPaths, subscribeOpenPath, type OpenTarget } from './open-queue.ts'
import { autoOpenEnabled, storeAutoOpen } from './prefs.ts'
import { resolveAbsolutePath } from './quote-path.ts'
import { embedMxfileInSvg, getHostImageDir, subscribeHostImageDir, wikiEmbed, wikiRelativePath, wikiSvgFileName } from './wiki-embed.ts'
import { WorkspaceRootStore } from './workspace-root.ts'
import styles from './board.module.css'

/**
 * Session store shape the board reads from. Only the per-Session `cwd` is
 * read here — which Session is on screen comes from the persisted selection
 * (see `workspace-root.ts`), because the list snapshot no longer carries it.
 */
export interface SessionListStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => { byId: Record<string, { cwd?: string }> }
}

const ICON_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v13H4z"/><path d="M4 9h16"/><circle cx="7.5" cy="12.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12.5" r="1.2" fill="currentColor" stroke="none"/><path d="M9 17l3-3 2 2 2-3"/></svg>`

const WARN_ICON_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.2" r="0.8" fill="currentColor" stroke="none"/></svg>`

export { ICON_SVG }

type SaveState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'ok'; message: string } | { kind: 'err'; message: string }

/** A file the sidebar asked this board to open, keyed so a repeat click reloads it. */
export interface BoardOpenRequest {
  key: string
  /** Absolute or workspace-relative path from the file address. */
  path: string
}

/**
 * A path the board can hand to `/dsh-drawio/read`: relative to `root`.
 * An address may carry either spelling.
 */
function workspaceRelative(root: string, path: string): string {
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '')
  const base = normalize(root)
  const target = normalize(path)
  if (base !== '' && (target === base || target.startsWith(`${base}/`))) {
    return target === base ? '' : target.slice(base.length + 1)
  }
  return path.replace(/\\/g, '/').replace(/^\/+/, '')
}

export function BoardView({
  makeApi,
  sessions,
  fontFamily,
  onClose,
  narrowClose = false,
  openRequest = null,
  onQuotePath,
}: {
  /** Binds one workspace root to a fresh API client (rebuilt on session switch). */
  makeApi: (root: string) => DrawioRemote
  sessions: SessionListStore
  fontFamily: string
  /**
   * Collapse or close the board, whenever the host has a way to do it.
   *
   * When `narrowClose` is set this control renders **only on a narrow
   * viewport** (CSS-gated, so no resize listener): below the Sidebar's
   * full-screen breakpoint the board covers the whole screen and the tab
   * strip's own close button is the only exit — on a phone that strip is
   * reachable, but the control has to be where the user is looking.
   */
  onClose?: () => void
  /** Render the close control only below the Sidebar's full-screen breakpoint. */
  narrowClose?: boolean
  /** Set when this tab was opened on a `.drawio` file; loads it in the editor. */
  openRequest?: BoardOpenRequest | null
  /** Insert the current file's absolute path into the active session's composer. */
  onQuotePath?: (absolutePath: string) => boolean
}): JSX.Element {
  const rootStore = useMemo(() => new WorkspaceRootStore({ sessions }), [sessions])
  useEffect(() => {
    rootStore.start()
    return () => { rootStore.dispose() }
  }, [rootStore])
  const root = useSyncExternalStore(
    useCallback((listener: () => void) => rootStore.subscribe(listener), [rootStore]),
    useCallback(() => rootStore.getSnapshot(), [rootStore]),
    useCallback(() => rootStore.getSnapshot(), [rootStore]),
  )
  const api = useMemo(() => (root === '' ? null : makeApi(root)), [root, makeApi])
  const imageDir = useSyncExternalStore(subscribeHostImageDir, getHostImageDir, getHostImageDir)
  const [entries, setEntries] = useState<ListEntry[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  /** Unsaved canvas: the official editor, loaded by a `load` message, no file yet. */
  const [drafting, setDrafting] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editorNonce, setEditorNonce] = useState(0)
  const [editorSrc, setEditorSrc] = useState('')
  const rootRef = useRef(root)
  rootRef.current = root
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const [xml, setXml] = useState('')
  const xmlRef = useRef(xml)
  xmlRef.current = xml
  const [draftName, setDraftName] = useState('')
  const draftNameRef = useRef(draftName)
  draftNameRef.current = draftName
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'idle' })
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [autoSaveEnabled, setAutoSaveEnabled] = useState(true)
  const lastSavedXmlRef = useRef('')
  const autoSavingRef = useRef(false)
  /** Monotonic document-session token; bumped on every file switch / reset. */
  const docSessionRef = useRef(0)
  /** Current iframe mount generation; matched against snapshots before writing. */
  const editorNonceRef = useRef(0)
  /** True only after the active iframe has finished loading the active document. */
  const editorReadyRef = useRef(false)
  /** First XML exported by the active iframe right after load (baseline for diffing). */
  const editorBaselineXmlRef = useRef<string | null>(null)
  /** Nonce currently sampling the post-load baseline so we do not sample twice. */
  const editorBaselineSamplingNonceRef = useRef(-1)
  const [renderResult, setRenderResult] = useState<{ svg: string; vertices: number; edges: number } | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [renderPending, setRenderPending] = useState(false)
  const previewRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<HTMLIFrameElement>(null)
  /** XML the draft iframe should load. Updated when the editor exports or saves. */
  const draftXmlRef = useRef(BLANK_DIAGRAM_XML)
  /** True once this draft canvas has accepted `load` — further loads would wipe shapes. */
  const draftLoadedRef = useRef(false)
  const draftingRef = useRef(false)
  const editorOpenRef = useRef(false)
  draftingRef.current = drafting
  editorOpenRef.current = editorOpen
  /** Resolves the in-flight editor export, if a save is waiting on one. */
  const exportWaitRef = useRef<{ kind: 'svg' | 'xml'; resolve: (value: string | null) => void; timer: number } | null>(null)

  const cancelPendingExport = useCallback((): void => {
    const pending = exportWaitRef.current
    if (pending !== null) {
      exportWaitRef.current = null
      window.clearTimeout(pending.timer)
      pending.resolve(null)
    }
  }, [])

  /**
   * Invalidate any in-flight export or auto-save bound to the previous document.
   * Called at the very start of every file switch, draft reset, workspace root
   * change, editor reload, or delete of the active file.
   */
  const bumpDocSession = useCallback((): number => {
    cancelPendingExport()
    const next = docSessionRef.current + 1
    docSessionRef.current = next
    editorReadyRef.current = false
    editorBaselineXmlRef.current = null
    editorBaselineSamplingNonceRef.current = -1
    return next
  }, [cancelPendingExport])

  /** Mount a fresh drawio iframe locked to `targetPath` (or a blank draft when null). */
  const launchEditor = useCallback((targetRoot: string, targetPath: string | null): number => {
    const nextNonce = editorNonceRef.current + 1
    editorNonceRef.current = nextNonce
    editorReadyRef.current = false
    editorBaselineXmlRef.current = null
    editorBaselineSamplingNonceRef.current = -1
    setEditorSrc(drawioEditorUrl({ root: targetRoot, path: targetPath }))
    setEditorNonce(nextNonce)
    setEditorOpen(true)
    return nextNonce
  }, [])

  // ---- zoom: fit-to-pane by default; an explicit zoom level once the user
  // zooms (toolbar buttons or ctrl/cmd + wheel, anchored at the cursor) -------
  const [zoom, setZoom] = useState(1)
  const [zoomFit, setZoomFit] = useState(true)
  const [paneSize, setPaneSize] = useState({ w: 0, h: 0 })

  // Natural diagram size from the rendered svg's viewBox.
  const naturalSize = useMemo(() => {
    if (renderResult === null) return null
    const match = /viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/.exec(renderResult.svg)
    return match === null ? null : { w: Number(match[3]), h: Number(match[4]) }
  }, [renderResult])

  // The scale that makes the diagram fit the pane (preserveAspectRatio meet).
  const fitScale = useMemo(() => {
    if (naturalSize === null || paneSize.w <= 0 || paneSize.h <= 0) return null
    return Math.min(paneSize.w / naturalSize.w, paneSize.h / naturalSize.h)
  }, [naturalSize, paneSize])

  const clampZoom = (value: number): number => Math.min(8, Math.max(0.2, value))

  const zoomBy = useCallback((factor: number): void => {
    if (fitScale === null) return
    setZoom(clampZoom((zoomFit ? fitScale : zoom) * factor))
    setZoomFit(false)
  }, [fitScale, zoomFit, zoom])

  const zoomReset = useCallback((): void => setZoomFit(true), [])

  // Wheel zoom: ctrl/cmd + wheel zooms around the cursor. Attached as a
  // NATIVE listener (passive:false) — the app shell's React delegation does
  // not reliably dispatch synthetic onWheel onto the preview subtree.
  useEffect(() => {
    const el = scrollRef.current
    if (el === null) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      if (fitScale === null) return
      const oldScale = zoomFit ? fitScale : zoom
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15
      const next = clampZoom(oldScale * factor)
      // Anchor the point under the cursor: compute the content-space position
      // before the scale change, then restore it once the new size is laid out.
      const rect = el.getBoundingClientRect()
      const px = event.clientX - rect.left + el.scrollLeft
      const py = event.clientY - rect.top + el.scrollTop
      const ratio = next / oldScale
      setZoom(next)
      setZoomFit(false)
      requestAnimationFrame(() => {
        el.scrollLeft = px * ratio - (event.clientX - rect.left)
        el.scrollTop = py * ratio - (event.clientY - rect.top)
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [fitScale, zoomFit, zoom, renderResult])

  const zoomLabel = naturalSize !== null && fitScale !== null
    ? `${Math.round((zoomFit ? fitScale : zoom) * 100)}%`
    : '—'

  // ---- view modes: SVG-first; XML source and the file list are hidden
  // behind toggles so the diagram gets the whole column by default -----------
  const [showSource, setShowSource] = useState(false)
  const showSourceRef = useRef(showSource)
  showSourceRef.current = showSource
  const [showFiles, setShowFiles] = useState(false)

  // ---- live follow: the board tracks the file the agent is editing ----------
  const [followEnabled, setFollowEnabled] = useState(true)
  const [userEditing, setUserEditing] = useState(false)
  const [fileMtime, setFileMtime] = useState<number | null>(null)
  const userEditingRef = useRef(false)
  userEditingRef.current = userEditing
  const followRef = useRef(true)
  followRef.current = followEnabled

  // ---- reveal policy: may agent drawing pop this panel open? ----------------
  // Seeded from the per-browser override (falling back to the host default
  // fetched by the plugin body) and written straight back to localStorage, so
  // the SSE consumer — which re-reads the store per event — honours a click
  // immediately, with no restart and no cross-tree plumbing.
  const [autoOpen, setAutoOpen] = useState(() => autoOpenEnabled())
  const toggleAutoOpen = (): void => {
    const next = !autoOpen
    setAutoOpen(next)
    storeAutoOpen(next)
  }

  // ---- file list ---------------------------------------------------------
  const refresh = useCallback(async (): Promise<void> => {
    if (root === '' || api === null) {
      setEntries(null)
      return
    }
    setListError(null)
    setEntries(null)
    try {
      const result = await api.list({ root })
      setEntries(result.entries)
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error))
      setEntries([])
    }
  }, [root, api])

  useEffect(() => {
    if (showFiles) void refresh()
  }, [refresh, showFiles])

  // Baseline for the editor's external-change poll. Declared up here because
  // opening a file (below) has to move it, or the next poll treats that read
  // as someone else's save and reloads the editor.
  const [lastKnownMtime, setLastKnownMtime] = useState<number | null>(null)

  // ---- open one file -------------------------------------------------------
  const openFile = useCallback(async (path: string, quiet = false): Promise<boolean> => {
    if (root === '' || api === null) return false
    const session = bumpDocSession()
    try {
      const result = await api.read({ root, path })
      if (docSessionRef.current !== session) return false
      setDrafting(false)
      setSelected(path)
      setDraftName(path.split('/').pop() ?? path)
      // An embedded SVG is a picture with the mxfile in `content`. The board
      // renders the mxfile; the file on disk stays the SVG.
      const loadedXml = diagramXmlForBoard(result.content)
      lastSavedXmlRef.current = loadedXml
      draftXmlRef.current = loadedXml
      setXml(loadedXml)
      setFileMtime(result.mtime)
      setLastKnownMtime(result.mtime)
      setSaveState({ kind: 'idle' })
      // If the embedded editor is open, force a brand-new iframe for the newly
      // selected file so the previous canvas can never leak into auto-save.
      if (editorOpenRef.current) {
        launchEditor(root, path)
      }
      return true
    } catch (error) {
      if (docSessionRef.current !== session) return false
      if (quiet) {
        // The path does not exist in this workspace: drop it instead of
        // leaving a stale selection and an error banner on screen.
        setDrafting(false)
        setSelected(null)
        setDraftName('')
        lastSavedXmlRef.current = ''
        draftXmlRef.current = BLANK_DIAGRAM_XML
        setXml('')
        setFileMtime(null)
        setRenderResult(null)
        setRenderError(null)
        return false
      }
      setRenderError(error instanceof Error ? error.message : String(error))
      return false
    }
  }, [root, api, bumpDocSession, launchEditor])

  // A Session switch changes the workspace root under the board (the root now
  // follows the selection, so it can move at runtime). Re-resolve the open file
  // against the new root: two Sessions of the same project keep their diagram,
  // a switch to another project drops the path that is not there.
  const previousRoot = useRef(root)
  useEffect(() => {
    const from = previousRoot.current
    previousRoot.current = root
    if (from === root) return
    bumpDocSession()
    if (selected === null || root === '') {
      setDrafting(false)
      setEditorOpen(false)
      setSelected(null)
      lastSavedXmlRef.current = ''
      draftXmlRef.current = BLANK_DIAGRAM_XML
      setXml('')
      setRenderResult(null)
      setRenderError(null)
      setFileMtime(null)
      setDraftName('')
      return
    }
    void openFile(selected, true)
    // `selected` is read at the moment the root moves; re-running on selection
    // changes is a no-op because the guard above already returned.
  }, [root, selected, openFile, bumpDocSession])

  // ---- live render (debounced) ----------------------------------------------
  useEffect(() => {
    if (xml.trim() === '') {
      setRenderResult(null)
      setRenderError(null)
      return
    }
    setRenderPending(true)
    const timer = setTimeout(() => {
      try {
        const diagrams = parseDiagrams(xml)
        const diagram = diagrams[0]!
        let vertices = 0
        let edges = 0
        const walk = (cells: typeof diagram.cells): void => {
          for (const cell of cells) {
            if (cell.edge) edges += 1
            else if (cell.vertex) vertices += 1
            walk(cell.children as typeof diagram.cells)
          }
        }
        walk(diagram.cells)
        const svg = diagramToSvg(diagram, { fontFamily })
        setRenderResult({ svg, vertices, edges })
        setRenderError(null)
      } catch (error) {
        setRenderResult(null)
        setRenderError(error instanceof Error ? error.message : String(error))
      } finally {
        setRenderPending(false)
      }
    }, 350)
    return () => {
      clearTimeout(timer)
      setRenderPending(false)
    }
  }, [xml, fontFamily])

  // Ask the official editor for an SVG that still embeds the mxfile.
  // Writing the save event's raw mxfile over a `.svg` would replace the
  // markdown image with XML. `asText` comes back as markup, not a data URI.
  const requestEmbeddedSvg = useCallback((): Promise<string | null> => {
    const iframe = editorRef.current
    const frame = iframe?.contentWindow
    if (iframe == null || frame == null) return Promise.resolve(null)
    // A save that lands before the canvas has shapes would export an empty
    // diagram and replace the markdown image. Refuse until the graph is up.
    try {
      const rendered = iframe.contentDocument !== null
        && iframe.contentDocument.querySelectorAll('.geDiagramContainer svg path, .geDiagramContainer svg rect, .geDiagramContainer foreignObject').length > 0
      if (!rendered) return Promise.resolve(null)
    } catch {
      return Promise.resolve(null)
    }
    const pending = exportWaitRef.current
    if (pending !== null) {
      window.clearTimeout(pending.timer)
      pending.resolve(null)
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (exportWaitRef.current?.resolve === resolve) exportWaitRef.current = null
        resolve(null)
      }, 20000)
      exportWaitRef.current = { kind: 'svg', resolve, timer }
      frame.postMessage(JSON.stringify({ action: 'export', format: 'xmlsvg', asText: true }), window.location.origin)
    })
  }, [])

  /** Current mxfile from the open editor. Null when the iframe is not answering. */
  const requestEditorXml = useCallback((): Promise<string | null> => {
    const frame = editorRef.current?.contentWindow
    if (frame == null) return Promise.resolve(null)
    const pending = exportWaitRef.current
    if (pending !== null) {
      window.clearTimeout(pending.timer)
      pending.resolve(null)
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (exportWaitRef.current?.resolve === resolve) exportWaitRef.current = null
        resolve(null)
      }, 8000)
      exportWaitRef.current = { kind: 'xml', resolve, timer }
      frame.postMessage(JSON.stringify({ action: 'export', format: 'xml' }), window.location.origin)
    })
  }, [])

  /** Bytes to write. `.svg` must stay an embedded SVG; other paths keep the mxfile. */
  const contentForDisk = useCallback(async (path: string, mxfile: string): Promise<string | null> => {
    if (!path.toLowerCase().endsWith('.svg')) return mxfile
    return requestEmbeddedSvg()
  }, [requestEmbeddedSvg])

  // ---- save -----------------------------------------------------------------
  const saveFile = useCallback(async (): Promise<void> => {
    if (root === '' || api === null) return
    const session = docSessionRef.current
    const targetRoot = root
    const targetPath = diagramSavePath(draftName, selected, imageDir)
    setSaveState({ kind: 'busy' })
    let contentXml = xml
    // The canvas lives in the iframe. The board's xml is only the last export,
    // so a save while the editor is open has to ask it for the current mxfile
    // — otherwise a blank draft would be written over the shapes just dragged.
    const editorReady = editorOpenRef.current && editorRef.current?.contentWindow != null
      && (!draftingRef.current || draftLoadedRef.current)
    if (editorReady) {
      const exported = await requestEditorXml()
      if (docSessionRef.current !== session) return
      if (exported !== null && exported.trim() !== '') {
        contentXml = exported
        draftXmlRef.current = exported
        setXml(exported)
      }
    }
    if (contentXml.trim() === '') {
      setSaveState({ kind: 'idle' })
      return
    }
    try {
      const content = await contentForDisk(targetPath, contentXml)
      if (docSessionRef.current !== session) return
      if (content === null) {
        setSaveState({ kind: 'err', message: t('save.svgExportFailed') })
        return
      }
      const result = await api.save({ root: targetRoot, path: targetPath, content })
      if (docSessionRef.current !== session) return
      lastSavedXmlRef.current = contentXml
      editorBaselineXmlRef.current = contentXml
      editorReadyRef.current = editorOpenRef.current
      setDrafting(false)
      setSelected(result.path)
      setLastKnownMtime(result.mtime)
      setFileMtime(result.mtime)
      setSaveState({ kind: 'ok', message: `${t('save.ok')}: ${result.path}` })
      void refresh()
    } catch (error) {
      if (docSessionRef.current !== session) return
      setSaveState({ kind: 'err', message: error instanceof Error ? error.message : String(error) })
    }
  }, [root, api, xml, draftName, selected, imageDir, refresh, contentForDisk, requestEditorXml])

  // ---- export PNG -------------------------------------------------------------
  const exportPng = useCallback(async (): Promise<void> => {
    if (renderResult === null) return
    try {
      const blob = new Blob([renderResult.svg], { type: 'image/svg+xml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const image = new Image()
      await new Promise<void>((resolveImage, reject) => {
        image.onload = () => resolveImage()
        image.onerror = () => reject(new Error('SVG decode failed'))
        image.src = url
      })
      const canvas = document.createElement('canvas')
      const scale = 2
      canvas.width = image.naturalWidth * scale
      canvas.height = image.naturalHeight * scale
      const ctx2d = canvas.getContext('2d')
      if (ctx2d === null) throw new Error('canvas unavailable')
      ctx2d.fillStyle = '#ffffff'
      ctx2d.fillRect(0, 0, canvas.width, canvas.height)
      ctx2d.drawImage(image, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(url)
      const pngUrl = canvas.toDataURL('image/png')
      const anchor = document.createElement('a')
      anchor.href = pngUrl
      anchor.download = `${(draftName || 'diagram').replace(/\.(drawio|xml|svg)$/i, '')}.png`
      anchor.click()
      setSaveState({ kind: 'ok', message: t('export.done') })
    } catch (error) {
      setSaveState({ kind: 'err', message: `${t('export.err')}: ${error instanceof Error ? error.message : String(error)}` })
    }
  }, [renderResult, draftName])

  // ---- copy SVG -----------------------------------------------------------------
  const copySvg = useCallback(async (): Promise<void> => {
    if (renderResult === null) return
    try {
      await navigator.clipboard.writeText(renderResult.svg)
      setSaveState({ kind: 'ok', message: t('copied') })
    } catch (error) {
      setSaveState({ kind: 'err', message: error instanceof Error ? error.message : String(error) })
    }
  }, [renderResult])

  // ---- current absolute path: copy / quote to chat -----------------------------
  const currentAbsolutePath = useMemo(() => {
    const rel = selected ?? (draftName.trim() !== '' ? draftName.trim() : '')
    return rel === '' ? '' : resolveAbsolutePath(root, rel)
  }, [root, selected, draftName])

  const copyPath = useCallback(async (): Promise<void> => {
    if (currentAbsolutePath === '') return
    try {
      await navigator.clipboard.writeText(currentAbsolutePath)
      setSaveState({ kind: 'ok', message: t('path.copied') })
    } catch (error) {
      setSaveState({ kind: 'err', message: error instanceof Error ? error.message : String(error) })
    }
  }, [currentAbsolutePath])

  const quotePath = useCallback((): void => {
    if (currentAbsolutePath === '' || onQuotePath === undefined) return
    const ok = onQuotePath(currentAbsolutePath)
    setSaveState(ok
      ? { kind: 'ok', message: t('path.quoted') }
      : { kind: 'err', message: t('path.quoteErr') })
  }, [currentAbsolutePath, onQuotePath])

  // Save an editable SVG under the configured image directory and copy
  // `![[name.drawio.svg]]` for the markdown cursor.
  const copyWiki = useCallback(async (): Promise<void> => {
    if (root === '' || api === null) return
    setSaveState({ kind: 'busy' })
    try {
      let svg: string | null = null
      const editorReady = editorOpenRef.current && editorRef.current?.contentWindow != null
      if (editorReady) svg = await requestEmbeddedSvg()
      if (svg === null) {
        let mxfile = xml
        if (editorReady) {
          const exported = await requestEditorXml()
          if (exported !== null && exported.trim() !== '') mxfile = exported
        }
        if (mxfile.trim() === '' || renderResult === null) {
          setSaveState({ kind: 'err', message: t('wiki.empty') })
          return
        }
        svg = embedMxfileInSvg(renderResult.svg, mxfile)
      }
      const fileName = wikiSvgFileName(selected, draftName)
      const rel = wikiRelativePath(imageDir, fileName)
      await api.save({ root, path: rel, content: svg })
      await navigator.clipboard.writeText(wikiEmbed(fileName))
      setSaveState({ kind: 'ok', message: t('wiki.copied', { name: fileName }) })
    } catch (error) {
      setSaveState({ kind: 'err', message: `${t('wiki.err')}: ${error instanceof Error ? error.message : String(error)}` })
    }
  }, [root, api, xml, renderResult, selected, draftName, imageDir, requestEmbeddedSvg, requestEditorXml])

  // ---- official drawio editor mode ---------------------------------------------
  // The standalone tab (「独立页面」): opened with window.open so it keeps an
  // `opener` reference for the save/popback bridge.
  const popoutRef = useRef<Window | null>(null)

  // Observe the preview pane. The board may first mount while the session
  // root is still '' (empty branch — no pane element), and the pane div is
  // replaced when the editor mode toggles, so re-attach whenever either
  // changes. The observer fires again on col open/close (display:none → 0).
  useEffect(() => {
    const el = previewRef.current
    if (el === null) return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect !== undefined) setPaneSize({ w: rect.width, h: rect.height })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [root, editorOpen])

  const openEditor = useCallback(async (): Promise<void> => {
    if (root === '' || api === null || selected === null) return
    const session = bumpDocSession()
    const targetPath = selected
    try {
      const info = await api.read({ root, path: targetPath })
      if (docSessionRef.current !== session) return
      const loadedXml = diagramXmlForBoard(info.content)
      lastSavedXmlRef.current = loadedXml
      draftXmlRef.current = loadedXml
      setXml(loadedXml)
      setFileMtime(info.mtime)
      setLastKnownMtime(info.mtime)
      setSaveState({ kind: 'idle' })
      launchEditor(root, targetPath)
    } catch (error) {
      if (docSessionRef.current !== session) return
      setSaveState({ kind: 'err', message: `${t('action.editor')}: ${error instanceof Error ? error.message : String(error)}` })
    }
  }, [root, api, selected, bumpDocSession, launchEditor])

  // A file click (chat, deliverable chip, or the sidebar tree) opens this tab
  // on that address. Load the original diagram and show the official editor,
  // which renders the full file instead of a generated PNG.
  const requestKey = openRequest?.key ?? ''
  const requestPath = openRequest?.path ?? ''
  useEffect(() => {
    if (requestKey === '' || requestPath === '' || root === '' || api === null) return
    const rel = workspaceRelative(root, requestPath)
    if (rel === '') return
    let cancelled = false
    const session = bumpDocSession()
    void (async (): Promise<void> => {
      try {
        const result = await api.read({ root, path: rel })
        if (cancelled || docSessionRef.current !== session) return
        const loadedXml = diagramXmlForBoard(result.content)
        setDrafting(false)
        setSelected(rel)
        setDraftName(rel.split('/').pop() ?? rel)
        lastSavedXmlRef.current = loadedXml
        draftXmlRef.current = loadedXml
        setXml(loadedXml)
        setFileMtime(result.mtime)
        setLastKnownMtime(result.mtime)
        setSaveState({ kind: 'idle' })
        launchEditor(root, rel)
      } catch (error) {
        if (cancelled || docSessionRef.current !== session) return
        setRenderError(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => { cancelled = true }
  }, [requestKey, requestPath, root, api, bumpDocSession, launchEditor])

  // Editor -> board save bridge (drawio posts {event:'save', xml} to the opener).
  const persistFromEditor = useCallback(async (xml: string): Promise<void> => {
    if (root === '' || api === null) return
    const session = docSessionRef.current
    const targetRoot = root
    const path = selected ?? diagramSavePath(draftName, null, imageDir)
    setSaveState({ kind: 'busy' })
    try {
      const content = await contentForDisk(path, xml)
      if (docSessionRef.current !== session) return
      if (content === null) {
        setSaveState({ kind: 'err', message: t('save.svgExportFailed') })
        return
      }
      const result = await api.save({ root: targetRoot, path, content })
      if (docSessionRef.current !== session) return
      lastSavedXmlRef.current = xml
      editorBaselineXmlRef.current = xml
      setDrafting(false)
      setSelected(result.path)
      setLastKnownMtime(result.mtime)
      setFileMtime(result.mtime)
      // Board state stays the mxfile the editor just saved, so the preview
      // keeps rendering. A `.svg` on disk is the embedded export instead.
      draftXmlRef.current = xml
      setXml(xml)
      setSaveState({ kind: 'ok', message: `${t('save.ok')}: ${result.path}` })
      void refresh()
    } catch (error) {
      if (docSessionRef.current !== session) return
      setSaveState({ kind: 'err', message: error instanceof Error ? error.message : String(error) })
    }
  }, [root, api, selected, draftName, imageDir, refresh, contentForDisk])

  /**
   * Mark the current iframe ready for periodic auto-save, after capturing its
   * post-load XML as a baseline so drawio's own serialization differences never
   * trigger a spurious write on a freshly opened file.
   */
  const markEditorReady = useCallback((session: number, nonce: number): void => {
    if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return
    if (editorReadyRef.current) return
    if (draftingRef.current) {
      draftLoadedRef.current = true
      editorBaselineXmlRef.current = BLANK_DIAGRAM_XML
      editorReadyRef.current = true
      return
    }
    if (editorBaselineSamplingNonceRef.current === nonce) return
    editorBaselineSamplingNonceRef.current = nonce
    void (async () => {
      try {
        const exported = await requestEditorXml()
        if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return
        if (exported !== null && exported.trim() !== '') {
          editorBaselineXmlRef.current = exported
          editorReadyRef.current = true
        }
      } finally {
        if (editorBaselineSamplingNonceRef.current === nonce) {
          editorBaselineSamplingNonceRef.current = -1
        }
      }
    })()
  }, [requestEditorXml])

  // Inject the diagram XML into the drawio editor. drawio does not require a
  // handshake to receive the load message, and its emit of `init` is
  // unreliable, so inject on a retry loop: every ~2s, cross-check whether the
  // canvas has rendered shapes; if not, push the XML (object + legacy string
  // forms) and keep polling until it lands or the budget runs out.
  const injectEditorXml = useCallback(async (): Promise<void> => {
    // A draft has no file to read, and re-posting `load` after the canvas is
    // up would wipe shapes the user already dragged.
    if (root === '' || api === null || selected === null || !editorOpen || draftingRef.current) return
    const session = docSessionRef.current
    const nonce = editorNonceRef.current
    const targetPath = selected
    for (let attempt = 0; attempt < 14; attempt += 1) {
      if (!editorOpenRef.current || draftingRef.current) return
      if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return
      if (editorReadyRef.current) return
      const iframe = editorRef.current
      if (iframe === undefined || iframe === null) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500))
        continue
      }
      // Rendered already? Stop injecting (avoids resetting user edits).
      try {
        const doc = iframe.contentDocument
        const rendered = doc !== null
          && doc.querySelectorAll('.geDiagramContainer svg path, .geDiagramContainer svg rect, .geDiagramContainer foreignObject').length > 0
        if (rendered) {
          markEditorReady(session, nonce)
          return
        }
      } catch {
        // Cross-origin or not ready: keep going.
      }
      try {
        const info = await api.read({ root, path: targetPath })
        if (draftingRef.current || !editorOpenRef.current) return
        if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return
        if (editorReadyRef.current) return
        const xml = diagramXmlForBoard(info.content)
        const target = iframe.contentWindow
        if (target !== null) {
          target.postMessage({ event: 'load', data: { xml } }, window.location.origin)
          target.postMessage(JSON.stringify({ action: 'load', xml }), window.location.origin)
        }
      } catch {
        // File unreadable: nothing to inject yet.
      }
      await new Promise((resolve) => window.setTimeout(resolve, 2000))
    }
  }, [editorOpen, root, api, selected, markEditorReady])

  useEffect(() => {
    if (!editorOpen) return
    const session = docSessionRef.current
    const nonce = editorNonceRef.current
    // Kick off right away; init acts as a soft first trigger.
    void injectEditorXml()
    const onMessage = (event: MessageEvent): void => {
      const frame = editorRef.current?.contentWindow
      if (frame === undefined || event.source !== frame) return
      let data = event.data
      // drawio posts its embed messages as JSON strings.
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch {
          return
        }
      }
      if (typeof data !== 'object' || data === null) return
      const message = data as { event?: string; xml?: string; data?: unknown }
      if (message.event === 'export') {
        const pending = exportWaitRef.current
        if (pending === null) return
        if (pending.kind === 'xml' && typeof message.xml === 'string' && message.xml.trim() !== '') {
          exportWaitRef.current = null
          window.clearTimeout(pending.timer)
          pending.resolve(message.xml)
          return
        }
        if (pending.kind === 'svg' && typeof message.data === 'string') {
          exportWaitRef.current = null
          window.clearTimeout(pending.timer)
          pending.resolve(svgTextFromExport(message.data))
        }
        return
      }
      if (message.event === 'init') {
        if (!draftingRef.current) void injectEditorXml()
        return
      }
      if (message.event === 'load') {
        markEditorReady(session, nonce)
        return
      }
      if (message.event === 'save' && typeof message.xml === 'string') {
        void persistFromEditor(message.xml)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [editorOpen, editorNonce, root, api, selected, persistFromEditor, injectEditorXml, markEditorReady])

  // Draft canvas: no `url=` on the iframe, so embed mode waits for `load`.
  // Keep posting until the diagram container is shown, then stop — a later
  // load would replace shapes the user has already dragged on.
  useEffect(() => {
    if (!editorOpen || !drafting) return
    const session = docSessionRef.current
    const nonce = editorNonceRef.current
    draftLoadedRef.current = false
    let posted = false
    let booted = false
    let attempts = 0
    let timer = 0
    const post = (): void => {
      const target = editorRef.current?.contentWindow
      if (target === null || target === undefined || draftLoadedRef.current) return
      target.postMessage(JSON.stringify({ action: 'load', xml: draftXmlRef.current }), window.location.origin)
      posted = true
    }
    const tick = (): void => {
      attempts += 1
      if (draftLoadedRef.current || attempts > 40) {
        draftLoadedRef.current = true
        markEditorReady(session, nonce)
        window.clearInterval(timer)
        return
      }
      let visibility: string | null = null
      try {
        const diagram = editorRef.current?.contentDocument?.querySelector('.geDiagramContainer')
        visibility = diagram instanceof HTMLElement ? diagram.style.visibility : null
      } catch {
        visibility = null
      }
      const step = draftLoadStep({ loaded: draftLoadedRef.current, posted, diagramVisibility: visibility, booted })
      if (step === 'stop') {
        draftLoadedRef.current = true
        markEditorReady(session, nonce)
        window.clearInterval(timer)
        return
      }
      if (step === 'post') post()
    }
    const onMessage = (event: MessageEvent): void => {
      const frame = editorRef.current?.contentWindow
      if (frame === undefined || event.source !== frame) return
      let data: unknown = event.data
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch {
          return
        }
      }
      if (typeof data !== 'object' || data === null) return
      const eventName = (data as { event?: string }).event
      if (eventName === 'init') {
        booted = true
        post()
      } else if (eventName === 'load') {
        draftLoadedRef.current = true
        markEditorReady(session, nonce)
      }
    }
    timer = window.setInterval(tick, 400)
    window.addEventListener('message', onMessage)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('message', onMessage)
    }
  }, [editorOpen, drafting, editorNonce, markEditorReady])

  // Standalone tab bridge (「独立页面」): the popout page was opened with
  // window.open, so it keeps an `opener` reference back to this page and its
  // postMessage calls arrive here. 保存 forwards the editor save (persisted
  // like the in-board editor); 弹回画板 exports the XML, persists it, shows
  // it in the board, and tells the tab to close itself.
  const popBackFromPopout = useCallback(async (xml: string): Promise<void> => {
    if (root === '' || api === null || selected === null) return
    const session = docSessionRef.current
    const targetRoot = root
    const targetPath = selected
    setSaveState({ kind: 'busy' })
    try {
      const content = await contentForDisk(targetPath, xml)
      if (docSessionRef.current !== session) return
      if (content === null) {
        setSaveState({ kind: 'err', message: t('save.svgExportFailed') })
        return
      }
      const result = await api.save({ root: targetRoot, path: targetPath, content })
      if (docSessionRef.current !== session) return
      lastSavedXmlRef.current = xml
      editorBaselineXmlRef.current = xml
      draftXmlRef.current = xml
      setLastKnownMtime(result.mtime)
      setFileMtime(result.mtime)
      setXml(xml)
      setSaveState({ kind: 'ok', message: t('popback.done') })
      // Make sure the side column is visible, then close the standalone tab.
      window.dispatchEvent(new CustomEvent('dsh-drawio:open-col'))
      try {
        popoutRef.current?.postMessage({ event: 'dsh-popback-done' }, window.location.origin)
      } catch {
        // Tab already closed: nothing to tell.
      }
      void refresh()
    } catch (error) {
      if (docSessionRef.current !== session) return
      setSaveState({ kind: 'err', message: error instanceof Error ? error.message : String(error) })
    }
  }, [root, api, selected, refresh, contentForDisk])

  const openPopout = useCallback((): void => {
    if (root === '' || selected === null) return
    // ?v= busts the static file's 1h cache when the popout page changes.
    const url = `/drawio/popout.html?v=3&root=${encodeURIComponent(root)}&path=${encodeURIComponent(selected)}`
    const win = window.open(url, '_blank')
    if (win !== null) popoutRef.current = win
  }, [root, selected])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const popout = popoutRef.current
      if (popout === null || event.source !== popout) return
      let data = event.data
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch {
          return
        }
      }
      if (typeof data !== 'object' || data === null) return
      const message = data as { event?: string; xml?: string; path?: string }
      if (message.event === 'dsh-popout-save' && typeof message.xml === 'string') {
        void persistFromEditor(message.xml)
        return
      }
      if (message.event === 'dsh-popback' && typeof message.xml === 'string') {
        void popBackFromPopout(message.xml)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [persistFromEditor, popBackFromPopout])

  // External change -> auto-reload the editor (the agent may have just edited
  // the file). Cheap stat poll (no content transfer); falls back to a full
  // read on hosts without the /stat route. The reload itself re-reads via
  // ?url=, so only the mtime is ever needed here. Only reload when the mtime
  // moved without this editor writing it.
  useEffect(() => {
    if (!editorOpen || root === '' || api === null || selected === null || drafting) return
    const timer = setInterval(async () => {
      const mtime = await fileMtimeOf(api, root, selected)
      if (mtime === null || mtime === lastKnownMtime) return
      if (selectedRef.current !== selected || rootRef.current !== root) return
      const wasEditorSave = lastKnownMtime !== null && mtime > lastKnownMtime
      setLastKnownMtime(mtime)
      if (wasEditorSave) {
        bumpDocSession()
        launchEditor(root, selected)
        setSaveState({ kind: 'ok', message: t('editor.externalReload') })
      }
    }, 2500)
    return () => clearInterval(timer)
  }, [editorOpen, root, api, selected, drafting, lastKnownMtime, bumpDocSession, launchEditor])

  const closeEditor = (): void => {
    const session = docSessionRef.current
    void (async () => {
      // Pull the canvas back into board state before unmounting the iframe,
      // so closing a draft does not throw away shapes that were not saved yet.
      if (editorOpenRef.current && editorRef.current?.contentWindow != null) {
        const exported = await requestEditorXml()
        if (docSessionRef.current !== session) return
        if (exported !== null && exported.trim() !== '') {
          draftXmlRef.current = exported
          setXml(exported)
        }
      }
      if (docSessionRef.current !== session) return
      bumpDocSession()
      setEditorOpen(false)
    })()
  }

  // The host broadcasts agent drawio activity through the open queue: live
  // events arrive here as they happen; the SSE replay may arrive BEFORE this
  // tree mounts and/or before a workspace root is selected, so the queue is
  // drained whenever a root becomes available (mount included). The host
  // watches every registered workspace, so an entry naming a DIFFERENT
  // workspace is skipped — it is not a file this board can show. Opening is
  // quiet either way: a path that is not there just leaves the board as it
  // was, instead of raising an error the user cannot act on.
  useEffect(() => {
    if (root === '' || api === null) return
    const openIfNew = (target: OpenTarget): void => {
      if (target.root !== undefined && target.root !== root) return
      void (async () => {
        const switched = selectedRef.current !== target.path
        if (switched) {
          const opened = await openFile(target.path, true)
          if (!opened) return
        }
        if (!target.edit) return
        if (!switched || !editorOpenRef.current) {
          bumpDocSession()
          launchEditor(root, target.path)
        }
      })()
    }
    const unsubscribe = subscribeOpenPath(openIfNew)
    const queued = drainOpenPaths()
    if (queued.length > 0) openIfNew(queued[queued.length - 1]!)
    return unsubscribe
  }, [root, api, openFile, bumpDocSession, launchEditor])

  // Live follow (preview mode): poll the file's stat every 1.5s (a tiny JSON
  // round trip, no content) and only read + re-render when the mtime moved —
  // unless the user is mid-edit (their keystrokes must not be clobbered).
  useEffect(() => {
    if (root === '' || api === null || selected === null || editorOpen) return
    let last = fileMtime
    const timer = window.setInterval(async () => {
      const mtime = await fileMtimeOf(api, root, selected)
      if (mtime === null || mtime === last) return
      if (selectedRef.current !== selected || rootRef.current !== root) return
      last = mtime
      setFileMtime(mtime)
      if (followRef.current && !userEditingRef.current) {
        try {
          const result = await api.read({ root, path: selected })
          if (selectedRef.current !== selected || rootRef.current !== root) return
          const loadedXml = diagramXmlForBoard(result.content)
          lastSavedXmlRef.current = loadedXml
          draftXmlRef.current = loadedXml
          setXml(loadedXml)
          setSaveState({ kind: 'ok', message: t('follow.synced') })
        } catch {
          // file vanished between stat and read: keep the current view
        }
      }
    }, 1500)
    return () => window.clearInterval(timer)
  }, [root, api, selected, editorOpen, fileMtime])

  // File list auto-refresh: catch agent-created/deleted diagrams. Only runs
  // while the pane is visible — the list scan walks the workspace tree, so
  // hidden-pane polling would be pure waste.
  useEffect(() => {
    if (root === '' || api === null) return
    if (!showFiles) return
    void refresh()
    const timer = window.setInterval(() => {
      if (!followRef.current) return
      void api.list({ root }).then((result) => {
        setEntries((prev) => {
          if (prev === null) return prev
          const key = (list: typeof prev): string => list.map(e => `${e.path}:${e.mtime}`).join('|')
          return key(result.entries) === key(prev) ? prev : result.entries
        })
      }).catch(() => {})
    }, 5000)
    return () => window.clearInterval(timer)
  }, [root, api, showFiles, refresh])


  const newFile = (): void => {
    bumpDocSession()
    const name = `diagram-${Date.now().toString(36)}.drawio`
    draftXmlRef.current = BLANK_DIAGRAM_XML
    lastSavedXmlRef.current = BLANK_DIAGRAM_XML
    draftLoadedRef.current = false
    setDrafting(true)
    setSelected(null)
    setDraftName(name)
    setXml(BLANK_DIAGRAM_XML)
    setRenderResult(null)
    setRenderError(null)
    setSaveState({ kind: 'idle' })
    setShowSource(false)
    launchEditor(root, null)
  }

  const confirmDelete = useCallback(async (): Promise<void> => {
    if (confirmDeletePath === null || root === '' || api === null || deleting) return
    const targetPath = confirmDeletePath
    setDeleting(true)
    try {
      await api.delete({ root, path: targetPath })
      setEntries((prev) => (prev === null ? prev : prev.filter((item) => item.path !== targetPath)))
      if (selectedRef.current === targetPath) {
        bumpDocSession()
        setSelected(null)
        setDrafting(false)
        setEditorOpen(false)
        setDraftName('')
        lastSavedXmlRef.current = ''
        draftXmlRef.current = BLANK_DIAGRAM_XML
        setXml('')
        setRenderResult(null)
        setRenderError(null)
        setFileMtime(null)
        setLastKnownMtime(null)
      }
      setSaveState({ kind: 'ok', message: t('delete.ok', { path: targetPath }) })
      setConfirmDeletePath(null)
    } catch (error) {
      setSaveState({ kind: 'err', message: `${t('delete.err')}: ${error instanceof Error ? error.message : String(error)}` })
      setConfirmDeletePath(null)
    } finally {
      setDeleting(false)
    }
  }, [confirmDeletePath, root, api, deleting, bumpDocSession])

  useEffect(() => {
    if (confirmDeletePath === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) setConfirmDeletePath(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [confirmDeletePath, deleting])

  // Periodic auto-save (every 5s) when editing in the embedded drawio editor
  // or the XML source textarea. Every tick freezes an immutable snapshot tied
  // to the current document session + iframe nonce + target path, and re-checks
  // it after every async step so switching files can never overwrite another
  // file with stale canvas XML.
  useEffect(() => {
    if (!autoSaveEnabled || root === '' || api === null) return
    const liveState = () => ({
      sessionId: docSessionRef.current,
      editorNonce: editorNonceRef.current,
      root: rootRef.current,
      selected: selectedRef.current,
      editorOpen: editorOpenRef.current,
      showSource: showSourceRef.current,
    })
    const timer = window.setInterval(() => {
      if (autoSavingRef.current || deleting || confirmDeletePath !== null) return
      void (async () => {
        const mode = editorOpenRef.current ? 'editor' : 'source'
        const target = resolveAutoSaveTarget({
          mode,
          root: rootRef.current,
          selected: selectedRef.current,
          drafting: draftingRef.current,
          draftName: draftNameRef.current,
          imageDir,
          editorOpen: editorOpenRef.current,
          editorReady: editorReadyRef.current,
          draftLoaded: draftLoadedRef.current,
          showSource: showSourceRef.current,
          existingPaths: entriesRef.current?.map((item) => item.path),
        })
        if (target === null) return

        const snapshot: AutoSaveSnapshot = {
          sessionId: docSessionRef.current,
          editorNonce: editorNonceRef.current,
          mode,
          root: rootRef.current,
          path: target.path,
          wasNew: target.wasNew,
        }

        if (mode === 'editor') {
          autoSavingRef.current = true
          try {
            const exported = await requestEditorXml()
            if (!isAutoSaveSnapshotValid(snapshot, liveState())) return
            if (!shouldAutoSaveXml({
              xml: exported,
              lastSavedXml: lastSavedXmlRef.current,
              baselineXml: editorBaselineXmlRef.current,
              wasNew: snapshot.wasNew,
              blankXml: BLANK_DIAGRAM_XML,
            })) return
            const content = await contentForDisk(snapshot.path, exported!)
            if (content === null || !isAutoSaveSnapshotValid(snapshot, liveState())) return
            const result = await api.save({ root: snapshot.root, path: snapshot.path, content })
            if (docSessionRef.current !== snapshot.sessionId) return
            lastSavedXmlRef.current = exported!
            editorBaselineXmlRef.current = exported!
            draftXmlRef.current = exported!
            setXml(exported!)
            setDrafting(false)
            setSelected(result.path)
            setLastKnownMtime(result.mtime)
            setFileMtime(result.mtime)
            setSaveState({ kind: 'ok', message: `${t('autosave.ok')}: ${result.path}` })
            if (snapshot.wasNew) void refresh()
          } catch {
            // Silent on periodic auto-save failure; manual Save still reports errors.
          } finally {
            autoSavingRef.current = false
          }
          return
        }

        const sourceXml = xmlRef.current
        if (!shouldAutoSaveXml({
          xml: sourceXml,
          lastSavedXml: lastSavedXmlRef.current,
          baselineXml: null,
          wasNew: false,
          blankXml: BLANK_DIAGRAM_XML,
        })) return
        autoSavingRef.current = true
        try {
          const content = await contentForDisk(snapshot.path, sourceXml)
          if (content === null || !isAutoSaveSnapshotValid(snapshot, liveState())) return
          const result = await api.save({ root: snapshot.root, path: snapshot.path, content })
          if (docSessionRef.current !== snapshot.sessionId) return
          lastSavedXmlRef.current = sourceXml
          setLastKnownMtime(result.mtime)
          setFileMtime(result.mtime)
          setSaveState({ kind: 'ok', message: `${t('autosave.ok')}: ${result.path}` })
        } catch {
          // Silent on periodic auto-save failure.
        } finally {
          autoSavingRef.current = false
        }
      })()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [autoSaveEnabled, root, api, deleting, confirmDeletePath, imageDir, requestEditorXml, contentForDisk, refresh])

  if (root === '') {
    return (
      <div className={styles.board}>
        <div className={styles.empty}>{t('panel.noRoot')}</div>
      </div>
    )
  }

  return (
    <div className={styles.board} data-dsh-drawio-board>
      <div className={styles.toolbar}>
        <span className={styles.title}>{t('panel.title')}</span>
        <span className={styles.root} title={root}>{root}</span>
        <button type="button" className={styles.btn} onClick={() => void refresh()}>{t('files.refresh')}</button>
        <button type="button" className={styles.btn} onClick={newFile}>{t('editor.newFile')}</button>
        <button
          type="button"
          className={showFiles ? styles.btnActive : styles.btn}
          title={t('files.tip')}
          onClick={() => setShowFiles((v) => !v)}
        >
          {t('files.toggle')}
        </button>
        <span className={styles.spacer} />
        <input
          className={styles.nameInput}
          value={draftName}
          placeholder={t('save.placeholder')}
          spellCheck={false}
          onChange={(event) => setDraftName(event.target.value)}
        />
        <button type="button" className={styles.btnPrimary} disabled={saveState.kind === 'busy'} onClick={() => void saveFile()}>
          {saveState.kind === 'busy' ? t('save.busy') : t('action.save')}
        </button>
        <button
          type="button"
          className={styles.btnDangerGhost}
          disabled={selected === null || deleting}
          title={selected !== null ? t('delete.fileTip', { path: selected }) : t('delete.tip')}
          onClick={() => { if (selected !== null) setConfirmDeletePath(selected) }}
        >
          {t('action.delete')}
        </button>
        <button type="button" className={styles.btn} disabled={renderResult === null} onClick={() => void exportPng()}>{t('action.exportPng')}</button>
        <button type="button" className={styles.btn} disabled={renderResult === null} onClick={() => void copySvg()}>{t('action.copySvg')}</button>
        <button
          type="button"
          className={styles.btn}
          disabled={saveState.kind === 'busy' || (xml.trim() === '' && renderResult === null)}
          title={`${t('wiki.tip')}\n${wikiRelativePath(imageDir, wikiSvgFileName(selected, draftName))}`}
          onClick={() => void copyWiki()}
        >
          {t('action.copyWiki')}
        </button>
        {onQuotePath !== undefined && (
          <button
            type="button"
            className={styles.btn}
            disabled={currentAbsolutePath === ''}
            title={currentAbsolutePath !== '' ? `${t('path.quoteTip')}\n${currentAbsolutePath}` : t('path.quoteTip')}
            onClick={quotePath}
          >
            {t('action.quotePath')}
          </button>
        )}
        <button
          type="button"
          className={styles.btn}
          disabled={currentAbsolutePath === ''}
          title={currentAbsolutePath !== '' ? `${t('path.copyTip')}\n${currentAbsolutePath}` : t('path.copyTip')}
          onClick={() => void copyPath()}
        >
          {t('action.copyPath')}
        </button>
        {!editorOpen && (
          <>
            <button type="button" className={styles.btn} disabled={renderResult === null} title={t('zoom.out')} onClick={() => zoomBy(0.8)}>−</button>
            <span className={styles.zoomLabel} title={t('zoom.tip')}>{zoomLabel}</span>
            <button type="button" className={styles.btn} disabled={renderResult === null} title={t('zoom.in')} onClick={() => zoomBy(1.25)}>+</button>
            <button
              type="button"
              className={zoomFit ? styles.btnActive : styles.btn}
              disabled={renderResult === null}
              title={t('zoom.fit')}
              onClick={zoomReset}
            >
              {t('zoom.fit')}
            </button>
          </>
        )}
        <button
          type="button"
          className={showSource ? styles.btnActive : styles.btn}
          title={t('source.tip')}
          onClick={() => setShowSource((v) => !v)}
        >
          {t('action.source')}
        </button>
        <button
          type="button"
          className={followEnabled ? styles.btnActive : styles.btn}
          title={t('follow.tip')}
          onClick={() => setFollowEnabled((v) => !v)}
        >
          {followEnabled ? t('follow.on') : t('follow.off')}
        </button>
        <button
          type="button"
          className={autoSaveEnabled ? styles.btnActive : styles.btn}
          title={t('autosave.tip')}
          onClick={() => setAutoSaveEnabled((v) => !v)}
        >
          {autoSaveEnabled ? t('autosave.on') : t('autosave.off')}
        </button>
        <button
          type="button"
          className={autoOpen ? styles.btnActive : styles.btn}
          title={t('reveal.tip')}
          onClick={toggleAutoOpen}
        >
          {autoOpen ? t('reveal.on') : t('reveal.off')}
        </button>
        <button
          type="button"
          className={selected === null || root === '' ? styles.btnDisabled : styles.btn}
          disabled={selected === null || root === ''}
          title={t('popout.tip')}
          onClick={openPopout}
        >
          {t('popout.open')}
        </button>
        <button
          type="button"
          className={root === '' || (selected === null && !drafting) ? styles.btnDisabled : editorOpen ? styles.btnActive : styles.btnPrimary}
          disabled={root === '' || (selected === null && !drafting)}
          onClick={() => {
            if (editorOpen) closeEditor()
            else if (drafting) {
              bumpDocSession()
              draftLoadedRef.current = false
              launchEditor(root, null)
            } else void openEditor()
          }}
        >
          {editorOpen ? t('action.editorClose') : t('action.editor')}
        </button>
        {onClose !== undefined && (
          <button
            type="button"
            className={narrowClose ? `${styles.btn} ${styles.closeNarrowOnly}` : styles.btn}
            data-dsh-drawio-close=""
            title={t('close.tip')}
            onClick={onClose}
          >
            {t('close.label')}
          </button>
        )}
      </div>

      <div className={styles.main}>
        {showFiles && (
        <div className={styles.filePane}>
          <div className={styles.fileHeader}>{entries === null ? t('files.loading') : `${entries.length} files`}</div>
          <div className={styles.fileList}>
            {listError !== null && <div className={styles.error}>{listError}</div>}
            {entries === null && listError === null && <div className={styles.hint}>{t('files.loading')}</div>}
            {entries !== null && entries.length === 0 && listError === null && <div className={styles.hint}>{t('files.empty')}</div>}
            {entries?.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className={selected === entry.path ? `${styles.file} ${styles.fileActive}` : styles.file}
                title={`${entry.path} · ${entry.size} B`}
                onClick={() => void openFile(entry.path)}
              >
                <span className={styles.fileIcon} dangerouslySetInnerHTML={{ __html: ICON_SVG }} />
                <span className={styles.fileName}>{entry.path}</span>
              </button>
            ))}
          </div>
        </div>
        )}

        <div className={styles.editPane}>
          {editorOpen && (selected !== null || drafting) ? (
            <>
              <div className={styles.editorHeader}>
                <span>{(drafting ? diagramSavePath(draftName, null, imageDir) : selected) ?? t('editor.newFile')} · {t('action.editor')}</span>
                {drafting && <span>{t('editor.draftHint')}</span>}
                <button type="button" className={styles.btn} onClick={() => {
                  const session = docSessionRef.current
                  const wasDraft = drafting
                  const reloadPath = selected
                  void (async () => {
                    if (wasDraft) {
                      const exported = await requestEditorXml()
                      if (docSessionRef.current !== session) return
                      if (exported !== null && exported.trim() !== '') {
                        draftXmlRef.current = exported
                        setXml(exported)
                      }
                    }
                    if (docSessionRef.current !== session) return
                    bumpDocSession()
                    draftLoadedRef.current = false
                    launchEditor(root, wasDraft ? null : reloadPath)
                  })()
                }}>{t('action.reload')}</button>
                {saveState.kind === 'ok' && <span className={styles.okInline}>{saveState.message}</span>}
                {saveState.kind === 'err' && <span className={styles.errorInline}>{saveState.message}</span>}
              </div>
              <iframe
                key={editorNonce}
                ref={editorRef}
                className={styles.editorFrame}
                src={editorSrc}
                title="drawio editor"
              />
            </>
          ) : (
            <>
          <div className={styles.previewHeader}>
            <span>{selected ?? t('editor.newFile')}</span>
            {renderError !== null && <span className={styles.errorInline}>{t('render.err')}</span>}
            {renderResult !== null && <span className={styles.stats}>{t('preview.stats', { vertices: renderResult.vertices, edges: renderResult.edges })}</span>}
          </div>
          <div className={styles.preview} ref={previewRef}>
            {renderResult === null && renderError === null && <div className={styles.hint}>{t('preview.empty')}</div>}
            {renderError !== null && <div className={styles.error}>{renderError}</div>}
            {renderResult !== null && (
              <div className={styles.previewScroll} ref={scrollRef}>
                <div
                  className={styles.previewSvg}
                  style={naturalSize === null || zoomFit
                    ? { width: '100%', height: '100%' }
                    : { width: naturalSize.w * zoom, height: naturalSize.h * zoom }}
                  dangerouslySetInnerHTML={{ __html: renderResult.svg }}
                />
              </div>
            )}
          </div>
          {showSource && (
            <>
              <textarea
                className={styles.editor}
                value={xml}
                spellCheck={false}
                placeholder={t('editor.placeholder')}
                onFocus={() => setUserEditing(true)}
                onBlur={() => setUserEditing(false)}
                onChange={(event) => setXml(event.target.value)}
              />
              {saveState.kind === 'err' && <div className={styles.errorBar}>{saveState.message}</div>}
              {saveState.kind === 'ok' && <div className={styles.okBar}>{saveState.message}</div>}
            </>
          )}
            </>
          )}
        </div>
      </div>

      {confirmDeletePath !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dsh-drawio-confirm-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.45)',
            backdropFilter: 'blur(2px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
          onClick={() => { if (!deleting) setConfirmDeletePath(null) }}
        >
          <div
            style={{
              width: 'min(400px, 100%)',
              background: 'var(--dsh-color-bg, #ffffff)',
              color: 'var(--dsh-color-text, #1d2129)',
              border: '1px solid var(--dsh-color-border, #e5e6eb)',
              borderRadius: '12px',
              padding: '20px 22px',
              boxShadow: '0 16px 40px rgba(0, 0, 0, 0.22)',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  background: 'rgba(212, 56, 13, 0.1)',
                  color: '#d4380d',
                  flex: 'none',
                }}
                dangerouslySetInnerHTML={{ __html: WARN_ICON_SVG }}
              />
              <div id="dsh-drawio-confirm-title" style={{ fontSize: '15px', fontWeight: 600, lineHeight: 1.4 }}>
                {t('delete.confirmTitle')}
              </div>
            </div>
            <div style={{ fontSize: '13px', lineHeight: 1.6, color: 'var(--dsh-color-text-2, #4e5969)' }}>
              <div>{t('delete.confirmBody', { path: confirmDeletePath })}</div>
              <div
                style={{
                  marginTop: '10px',
                  padding: '8px 10px',
                  borderRadius: '6px',
                  background: 'var(--dsh-color-fill, #f7f8fa)',
                  border: '1px solid var(--dsh-color-border, #e5e6eb)',
                  fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace",
                  fontSize: '12px',
                  color: 'var(--dsh-color-text, #1d2129)',
                  wordBreak: 'break-all',
                }}
              >
                {confirmDeletePath}
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '4px' }}>
              <button
                type="button"
                disabled={deleting}
                style={{
                  border: '1px solid var(--dsh-color-border, #d9d9d9)',
                  background: 'var(--dsh-color-fill, #f7f8fa)',
                  color: 'var(--dsh-color-text, #1d2129)',
                  borderRadius: '6px',
                  padding: '6px 14px',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: deleting ? 'default' : 'pointer',
                  opacity: deleting ? 0.5 : 1,
                }}
                onClick={() => setConfirmDeletePath(null)}
              >
                {t('delete.confirmCancel')}
              </button>
              <button
                type="button"
                disabled={deleting}
                style={{
                  border: '1px solid #d4380d',
                  background: '#d4380d',
                  color: '#ffffff',
                  borderRadius: '6px',
                  padding: '6px 16px',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: deleting ? 'default' : 'pointer',
                  opacity: deleting ? 0.65 : 1,
                }}
                onClick={() => void confirmDelete()}
              >
                {deleting ? t('delete.busy') : t('delete.confirmOk')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Current mtime of one diagram file — the cheap poll primitive. Prefers the
 * light /stat route; falls back to a full read on hosts without it (the
 * client stays compatible across host versions). Returns null when the file
 * is unreadable.
 */
async function fileMtimeOf(api: DrawioRemote, root: string, path: string): Promise<number | null> {
  try {
    return (await api.stat({ root, path })).mtime
  } catch {
    try {
      return (await api.read({ root, path })).mtime
    } catch {
      return null
    }
  }
}