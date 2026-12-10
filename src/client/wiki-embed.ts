/**
 * Obsidian wiki embeds for the board's 「复制 ![[]]」 action.
 *
 * The sidebar preview rewrites `![[name.drawio.svg]]` into an image whose
 * file lives in one project-relative directory (default `images`). This module
 * names that file, builds the embed, and stores the mxfile on the SVG so the
 * board can open the picture again.
 *
 * @module dsh-drawio/client/wiki-embed
 */

import { DEFAULT_IMAGE_DIR, parseImageDir } from '../config.ts'

const listeners = new Set<() => void>()
let hostImageDir = DEFAULT_IMAGE_DIR

/** Record the directory from `/dsh-drawio/config`. */
export function setHostImageDir(value: unknown): void {
  const next = parseImageDir(value)
  if (next === hostImageDir) return
  hostImageDir = next
  for (const listener of listeners) listener()
}

/** The configured image directory (`images` until config arrives). */
export function getHostImageDir(): string {
  return hostImageDir
}

/** Subscribe to {@link setHostImageDir}. */
export function subscribeHostImageDir(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * `flow.drawio.svg` for a workspace path or a draft name.
 * Extensions `.drawio.svg`, `.drawio.xml`, `.drawio`, `.svg`, and `.xml` are
 * stripped once. Characters that would break `![[...]]` are dropped.
 */
export function wikiSvgFileName(selected: string | null, draftName: string): string {
  const raw = (selected ?? draftName).trim()
  const base = raw.split(/[/\\]/).pop() ?? ''
  let stem = base
  const lower = stem.toLowerCase()
  if (lower.endsWith('.drawio.svg')) stem = stem.slice(0, -'.drawio.svg'.length)
  else if (lower.endsWith('.drawio.xml')) stem = stem.slice(0, -'.drawio.xml'.length)
  else if (lower.endsWith('.drawio')) stem = stem.slice(0, -'.drawio'.length)
  else if (lower.endsWith('.svg')) stem = stem.slice(0, -'.svg'.length)
  else if (lower.endsWith('.xml')) stem = stem.slice(0, -'.xml'.length)
  stem = stem.replace(/[[\]|#\r\n]/g, '').trim()
  if (stem === '' || stem === '.' || stem === '..') stem = 'diagram'
  return `${stem}.drawio.svg`
}

/** Workspace-relative path of the wiki image. */
export function wikiRelativePath(imageDir: string, fileName: string): string {
  const dir = parseImageDir(imageDir)
  return `${dir}/${fileName}`
}

/** The clipboard text: `![[flow.drawio.svg]]`. */
export function wikiEmbed(fileName: string): string {
  return `![[${fileName}]]`
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Put `mxfile` on the SVG `content` attribute. An existing attribute is
 * replaced; a picture without one gains it on the opening tag.
 */
export function embedMxfileInSvg(svg: string, mxfile: string): string {
  const attr = `content="${escapeAttr(mxfile)}"`
  const start = svg.search(/<svg\b/i)
  if (start < 0) return svg
  const end = svg.indexOf('>', start)
  if (end < 0) return svg
  const open = svg.slice(start, end)
  if (/\bcontent\s*=/.test(open)) {
    const replaced = open.replace(/\scontent\s*=\s*(["'])[\s\S]*?\1/i, ` ${attr}`)
    return svg.slice(0, start) + replaced + svg.slice(end)
  }
  return svg.slice(0, start) + `<svg ${attr}` + svg.slice(start + '<svg'.length)
}
