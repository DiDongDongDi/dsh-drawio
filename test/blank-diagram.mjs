/**
 * Blank diagram the board opens before a file exists (see blank-diagram.ts).
 */
import assert from 'node:assert/strict'
import { parseDiagrams } from '../lib/index.js'
import { BLANK_DIAGRAM_XML, diagramSavePath, draftLoadStep, drawioEditorUrl } from '../lib/blank-diagram.js'

const failures = []
const check = (name, fn) => {
  try {
    fn()
  } catch (error) {
    failures.push(`${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

check('blank mxfile parses as a diagram with no shapes', () => {
  const diagrams = parseDiagrams(BLANK_DIAGRAM_XML)
  assert.equal(diagrams.length, 1)
  assert.equal(diagrams[0].cells.length, 0)
})

check('a draft editor url does not fetch a file and still opens the shape panel', () => {
  const url = drawioEditorUrl({ root: '/proj', path: null })
  assert.equal(url.includes('url='), false)
  assert.equal(url.includes('libs='), true)
  assert.equal(url.includes('embed=1'), true)
  assert.equal(url.includes('proto=json'), true)
})

check('a saved file is loaded once through the raw route', () => {
  const url = drawioEditorUrl({ root: '/proj a', path: 'diagrams/a b.drawio' })
  const raw = '/dsh-drawio/raw?root=' + encodeURIComponent('/proj a') + '&path=' + encodeURIComponent('diagrams/a b.drawio')
  assert.equal(url.includes('url=' + encodeURIComponent(raw)), true)
  assert.equal(url.includes('libs='), false)
  // percent signs inside the raw URL are encoded once more as a query value
  assert.equal(url.includes('%2520'), true)
  assert.equal(url.includes('%252520'), false)
})

check('save path places new drafts under the configured image directory', () => {
  assert.equal(diagramSavePath('', null), 'images/diagram.drawio.svg')
  assert.equal(diagramSavePath('flow', null), 'images/flow.drawio.svg')
  assert.equal(diagramSavePath('flow.drawio', null), 'images/flow.drawio')
  assert.equal(diagramSavePath('pic.svg', null), 'images/pic.svg')
  assert.equal(diagramSavePath('flow', null, 'assets/diagrams'), 'assets/diagrams/flow.drawio.svg')
  assert.equal(diagramSavePath('docs/flow.drawio', null, 'assets/diagrams'), 'docs/flow.drawio')
})

check('save path keeps the directory of the open file', () => {
  assert.equal(diagramSavePath('next.drawio', 'images/old.drawio'), 'images/next.drawio')
  assert.equal(diagramSavePath('next.drawio', 'root.drawio'), 'next.drawio')
})

check('draft load waits until embed has hidden the canvas', () => {
  assert.equal(draftLoadStep({ loaded: false, posted: false, diagramVisibility: null, booted: false }), 'wait')
  assert.equal(draftLoadStep({ loaded: false, posted: false, diagramVisibility: '', booted: false }), 'wait')
})

check('draft load posts while the canvas is hidden or the editor has booted', () => {
  assert.equal(draftLoadStep({ loaded: false, posted: false, diagramVisibility: 'hidden', booted: false }), 'post')
  assert.equal(draftLoadStep({ loaded: false, posted: false, diagramVisibility: null, booted: true }), 'post')
  assert.equal(draftLoadStep({ loaded: false, posted: true, diagramVisibility: 'hidden', booted: true }), 'post')
})

check('draft load stops once the canvas is visible so a later post cannot wipe shapes', () => {
  assert.equal(draftLoadStep({ loaded: false, posted: true, diagramVisibility: '', booted: true }), 'stop')
  assert.equal(draftLoadStep({ loaded: true, posted: false, diagramVisibility: 'hidden', booted: false }), 'stop')
})

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('blank-diagram ok')
