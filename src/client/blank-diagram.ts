/**
 * A new diagram the board can hand to the official editor before any file
 * exists. Embed mode stays disabled until it receives this XML; once loaded,
 * the shape panel is usable and nothing has to be pasted first.
 *
 * @module dsh-drawio/client/blank-diagram
 */

import { parseImageDir } from '../config.ts'

/** Empty mxfile: one page, no vertices. The editor treats it as a blank canvas. */
export const BLANK_DIAGRAM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="dsh-drawio" version="0.1.0">
  <diagram id="blank" name="Page-1">
    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`

/**
 * Official editor URL. A saved file is loaded via `url=`; a draft omits it
 * and is filled by a `load` message so embed mode does not try to fetch a
 * path that is not on disk yet.
 *
 * An empty `libs` param is enough to open the shape panel inside a narrow
 * sidebar (the minimal theme otherwise waits for a 1000px-wide iframe) and
 * does not replace the default libraries.
 */
export function drawioEditorUrl(options: { root: string; path: string | null }): string {
  const params = new URLSearchParams({
    embed: '1',
    spin: '1',
    proto: 'json',
    ui: 'min',
    mod: '0',
    v: '0.2.24',
  })
  if (options.path === null) {
    params.set('libs', '')
    return `/drawio/index.html?${params.toString()}`
  }
  // Encode the raw URL exactly once. Putting it through URLSearchParams would
  // double-encode the % facets.
  const raw = `/dsh-drawio/raw?root=${encodeURIComponent(options.root)}&path=${encodeURIComponent(options.path)}`
  return `/drawio/index.html?${params.toString()}&url=${encodeURIComponent(raw)}`
}

/** Workspace-relative path for 「保存到项目」. */
export function diagramSavePath(draftName: string, selected: string | null, defaultDir?: string): string {
  const name = draftName.trim() === '' ? 'diagram.drawio.svg' : draftName.trim()
  const target = name.endsWith('.drawio') || name.endsWith('.xml') || name.endsWith('.svg') ? name : `${name}.drawio.svg`
  if (selected !== null) {
    const dir = !selected.includes('/') ? '' : selected.split('/').slice(0, -1).join('/')
    return dir === '' ? target : `${dir}/${target}`
  }
  const normalized = target.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normalized.includes('/')) return normalized
  const dir = parseImageDir(defaultDir)
  return `${dir}/${normalized}`
}

/** Next step for pushing a draft into an embed iframe that is still booting. */
export type DraftLoadStep = 'wait' | 'post' | 'stop'

/**
 * Embed mode hides `.geDiagramContainer` until the host's `load` message
 * lands, then shows it. Post while it is hidden (the canvas is not editable
 * yet, so a repeat cannot wipe shapes). Stop once it is visible — another
 * `load` would replace whatever the user has dragged on.
 *
 * A visible container *before* the first post is the pre-embed frame, not a
 * loaded diagram, so that still waits.
 */
export function draftLoadStep(input: {
  loaded: boolean
  posted: boolean
  /** Inline `visibility` of `.geDiagramContainer`, or null when the node is absent. */
  diagramVisibility: string | null
  /** True after the editor's `init` message. */
  booted: boolean
}): DraftLoadStep {
  if (input.loaded) return 'stop'
  const hidden = input.diagramVisibility === 'hidden'
  const shown = input.diagramVisibility !== null && !hidden
  if (!input.posted) {
    if (hidden || input.booted) return 'post'
    return 'wait'
  }
  if (shown) return 'stop'
  return 'post'
}
