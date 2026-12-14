/**
 * Session-scoped auto-open and open-queue isolation tests
 * (`src/client/auto-open.ts` and `src/client/open-queue.ts`).
 */
import assert from 'node:assert/strict'
import { isActivityForSession, shouldAutoOpen } from '../lib/auto-open.js'
import { drainOpenPaths, queueOpenPath } from '../lib/open-queue.js'

const failures = []
const check = (name, fn) => {
  try {
    fn()
  } catch (error) {
    failures.push(`${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

check('exact session match returns true', () => {
  assert.equal(isActivityForSession('sess-a', 'sess-a'), true)
})

check('different session returns false', () => {
  assert.equal(isActivityForSession('sess-a', 'sess-b'), false)
})

check('missing activity sessionId (e.g. fs watcher) never matches', () => {
  assert.equal(isActivityForSession(undefined, 'sess-a'), false)
  assert.equal(isActivityForSession('', 'sess-a'), false)
})

check('missing mounted sessionId never matches', () => {
  assert.equal(isActivityForSession('sess-a', undefined), false)
  assert.equal(isActivityForSession('sess-a', ''), false)
})

check('subagent activity matches its ancestor main session', () => {
  const byId = {
    'main-1': { origin: 'user' },
    'sub-1': { origin: 'subagent', parentId: 'main-1' },
    'sub-2': { origin: 'subagent', parentId: 'sub-1' },
    'other-main': { origin: 'user' },
    'other-sub': { origin: 'subagent', parentId: 'other-main' },
  }
  assert.equal(isActivityForSession('sub-1', 'main-1', byId), true)
  assert.equal(isActivityForSession('sub-2', 'main-1', byId), true)
  assert.equal(isActivityForSession('other-sub', 'main-1', byId), false)
  assert.equal(isActivityForSession('sub-1', 'other-main', byId), false)
})

check('cyclic parentId terminates safely and returns false', () => {
  const byId = {
    'a': { origin: 'subagent', parentId: 'b' },
    'b': { origin: 'subagent', parentId: 'a' },
  }
  assert.equal(isActivityForSession('a', 'main-1', byId), false)
})

check('shouldAutoOpen refuses unrelated session even when enabled on wide viewport', () => {
  assert.equal(shouldAutoOpen({ enabled: true, replay: false, viewportWidth: 1440, sessionMatches: false }), false)
  assert.equal(shouldAutoOpen({ enabled: true, replay: false, viewportWidth: 1440, sessionMatches: true }), true)
  assert.equal(shouldAutoOpen({ enabled: true, replay: true, viewportWidth: 1440, sessionMatches: true }), false)
  assert.equal(shouldAutoOpen({ enabled: true, replay: false, viewportWidth: 600, sessionMatches: true }), false)
  assert.equal(shouldAutoOpen({ enabled: false, replay: false, viewportWidth: 1440, sessionMatches: true }), false)
})

check('drainOpenPaths with predicate only drains matching session targets', () => {
  drainOpenPaths() // reset
  queueOpenPath('a.drawio', '/repo', false, 'sess-a')
  queueOpenPath('b.drawio', '/repo', false, 'sess-b')
  queueOpenPath('c.drawio', '/repo', false, 'sess-a')

  const forA = drainOpenPaths((t) => t.sessionId === 'sess-a')
  assert.deepEqual(forA.map((t) => t.path), ['a.drawio', 'c.drawio'])

  const forB = drainOpenPaths((t) => t.sessionId === 'sess-b')
  assert.deepEqual(forB.map((t) => t.path), ['b.drawio'])

  assert.deepEqual(drainOpenPaths(), [])
})

if (failures.length > 0) {
  console.error('auto-open: FAILED')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('auto-open: ok')
