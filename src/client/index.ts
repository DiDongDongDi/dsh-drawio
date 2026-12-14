/**
 * dsh-drawio, browser half: puts the 画板 in the product's right Sidebar as a
 * tab of its own, and adds the header control that opens it.
 *
 * The board used to be a hand-built grid column beside the conversation, with
 * an entry row injected into the left Sidebar. Both are gone: the Sidebar owns
 * the panel now, which is the only arrangement in which the conversation, the
 * Sidebar and the board can share a screen — see `sidebar-controller.ts` for
 * the measurement that made the old design unworkable.
 *
 * Host communication goes over the /dsh-drawio HTTP routes via plain fetch —
 * no typert remote machinery (the family pattern: dsh-ssh and
 * dsh-aionui-panel do the same). Failure policy: DOM and slot problems are
 * logged, never thrown — an external plugin must not take the web GUI down.
 *
 * @module dsh-drawio/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { subscribeDrawioEvents } from './events.ts'
import { queueOpenPath } from './open-queue.ts'
import { noteActivityRoot } from './workspace-root.ts'
import { isActivityForSession, shouldAutoOpen, type SessionLineageEntry } from './auto-open.ts'
import { autoOpenEnabled, setHostAutoOpen } from './prefs.ts'
import { mountHeaderEntry } from './header-entry.ts'
import { mountDrawioSidebarTab, TAB_KIND } from './sidebar-tab.tsx'
import { installNarrowStyles } from './narrow-styles.ts'
import { mountNarrowEntry } from './narrow-entry.ts'
import { DrawioSidebarController, type FrameLayoutFace, type SidebarRightFace } from './sidebar-controller.ts'
import { DrawioApi, type DrawioRemote } from './api.ts'
import { ZH, EN } from './locales.ts'
import { insertPathToComposer } from './quote-path.ts'
import { setHostImageDir } from './wiki-embed.ts'
import type { SessionListStore } from './board.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Drawio surface copy. */
    'drawio': string
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'drawio'

/** Plugin name: matches the package name, the graph row id, and the bundle id. */
export const name = '@imrocchan/dsh-drawio'

/** Services the surfaces read. */
export const inject = ['slots', 'locale', 'sessions']

/** Bind one workspace root to a fresh API client (rebuilt on session switch). */
function makeApi(root: string): DrawioRemote {
  return new DrawioApi(root)
}

/**
 * Current viewport width, read at decision time (not cached): the shells can
 * be resized or emulated after load, and the narrow-screen rule has to see
 * the width the user is actually on.
 */
function viewportWidth(): number {
  if (typeof window === 'undefined') return Number.POSITIVE_INFINITY
  return window.innerWidth
}

/** The host's label font family, when it publishes one. */
function readFontFamily(): string {
  const fallback = "Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif"
  try {
    if (typeof document === 'undefined') return fallback
    const value = getComputedStyle(document.documentElement).getPropertyValue('--dsh-drawio-font').trim()
    return value !== '' ? value : fallback
  } catch {
    return fallback
  }
}

/**
 * Learn the host's reveal policy once, over the plugin's own route.
 *
 * Client plugin entries are created with a name and nothing else (see
 * `dsh-client-modules`), so the browser half cannot read the loader config the
 * host applied. `/dsh-drawio/config` is that bridge. It settles asynchronously
 * and a failure is silent: the prefs default (off) stands, which is the
 * non-intrusive direction.
 */
async function loadHostAutoOpen(): Promise<void> {
  try {
    const response = await fetch('/dsh-drawio/config', { headers: { accept: 'application/json' } })
    const envelope = await response.json() as { ok?: boolean; value?: { boardAutoOpen?: unknown; imageDir?: unknown } }
    if (envelope.ok === true && typeof envelope.value?.boardAutoOpen === 'boolean') {
      setHostAutoOpen(envelope.value.boardAutoOpen)
    }
    if (envelope.ok === true) setHostImageDir(envelope.value?.imageDir)
  } catch {
    // Route missing (older host) or offline: keep the safe default.
  }
}

/**
 * Browser plugin body: dictionaries, the 画板 tab type and its seats, the
 * header entry that opens it, and the activity subscription that reveals it
 * while the agent draws.
 *
 * @param ctx - client root context.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-drawio: dictionaries')

  // The Sidebar service is read inside `ctx.inject`: at apply time the Sidebar
  // has not provided it yet, and reading it there would silently leave the tab
  // type unregistered (see sidebar-tab.ts). The frame's panel-action face is
  // read the same way, and for the same reason.
  let face: SidebarRightFace | undefined
  let layout: FrameLayoutFace | undefined
  const controller = new DrawioSidebarController(() => face, () => layout, TAB_KIND)
  const disposers: Array<() => void> = []

  ctx.inject(['sidebarRight'], (sidebarCtx) => {
    const service = (sidebarCtx as unknown as { sidebarRight?: SidebarRightFace }).sidebarRight
    if (service === undefined) {
      console.warn('[dsh-drawio] the right Sidebar is not loaded: the 画板 has no surface')
      return
    }
    face = service
    ctx.effect(() => () => { face = undefined }, 'dsh-drawio: sidebar face')
  })

  ctx.inject(['layout'], (layoutCtx) => {
    const service = (layoutCtx as unknown as { layout?: FrameLayoutFace }).layout
    if (service === undefined) return
    layout = service
    ctx.effect(() => () => { layout = undefined }, 'dsh-drawio: frame layout face')
  })

  // Tab type + its two seats. Split from the header entry below so a failure
  // in one never costs the other.
  try {
    disposers.push(mountDrawioSidebarTab(ctx, {
      makeApi,
      sessions: ctx.sessions.list as unknown as SessionListStore,
      fontFamily: readFontFamily(),
      controller,
      onQuotePath: (absolutePath: string) => insertPathToComposer(ctx, absolutePath),
    }))
  } catch (error) {
    console.error('[dsh-drawio] mounting the board tab failed:', error)
  }

  try {
    disposers.push(mountHeaderEntry(controller))
  } catch (error) {
    console.error('[dsh-drawio] mounting the header entry failed:', error)
  }

  // The phone's way in. Hidden by the stylesheet wherever the header control
  // exists, so this costs a wide viewport nothing.
  try {
    disposers.push(mountNarrowEntry(controller))
  } catch (error) {
    console.error('[dsh-drawio] mounting the navigation entry failed:', error)
  }

  // The narrow-screen fix-up: the shell's mobile layout collapses the frame's
  // panel column, which is where the Sidebar's full-screen panel anchors. See
  // narrow-styles.ts.
  disposers.push(installNarrowStyles())

  const readMountedSessionId = (): string | undefined => {
    try {
      const value = face?.mounted?.getSnapshot()
      return typeof value === 'string' && value !== '' ? value : undefined
    } catch {
      return undefined
    }
  }

  const readSessionsById = (): Record<string, SessionLineageEntry | undefined> | undefined => {
    try {
      const snap = (ctx.sessions.list as unknown as SessionListStore).getSnapshot()
      return snap?.byId
    } catch {
      return undefined
    }
  }

  // Agent drawio activity -> point the board at the file the agent is drawing,
  // and (live events only, screen permitting, and ONLY when the event belongs
  // to the currently mounted session or one of its subagents) reveal the board.
  // The path goes through the open queue rather than a window event: the SSE
  // replay can arrive before the board tree has mounted its listeners, and the
  // board drains only entries matching its own session once a root is ready.
  disposers.push(subscribeDrawioEvents(({ activity, replay }) => {
    const mountedSessionId = readMountedSessionId()
    const sessionMatches = isActivityForSession(activity.sessionId, mountedSessionId, readSessionsById())
    if (sessionMatches) {
      noteActivityRoot(activity.root)
    }
    if (typeof activity.path === 'string' && activity.path !== '') {
      queueOpenPath(activity.path, activity.root, false, activity.sessionId)
    }
    if (shouldAutoOpen({
      enabled: autoOpenEnabled(),
      replay,
      viewportWidth: viewportWidth(),
      sessionMatches,
    })) {
      controller.reveal()
    }
  }))

  // Markdown image preview (dsh-better-sidebar) cannot claim a plain `.svg`
  // — that would steal every image — so an SVG that embeds an mxfile asks
  // the board to open it. The queue holds the path until this tree mounts.
  const onOpenFile = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail !== 'object' || detail === null) return
    const record = detail as { path?: unknown; root?: unknown; edit?: unknown }
    if (typeof record.path !== 'string' || record.path === '') return
    const root = typeof record.root === 'string' && record.root !== '' ? record.root : undefined
    if (root !== undefined) noteActivityRoot(root)
    queueOpenPath(record.path, root, record.edit === true, readMountedSessionId())
    controller.reveal()
  }
  window.addEventListener('dsh-drawio:open-file', onOpenFile)
  disposers.push(() => window.removeEventListener('dsh-drawio:open-file', onOpenFile))

  // The host default for the reveal policy. Read before the subscription is
  // used rather than after: the first live event may arrive while the fetch is
  // still in flight, and an unknown default has to mean "do not pop".
  void loadHostAutoOpen()

  ctx.effect(() => () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch (error) {
        console.warn('[dsh-drawio] releasing a surface failed:', error)
      }
    }
    controller.dispose()
  }, 'dsh-drawio: surfaces')
}
