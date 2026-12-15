/**
 * Regression guards for periodic auto-save file-switch isolation (see autosave-guard.ts).
 */
import assert from 'node:assert/strict'
import { BLANK_DIAGRAM_XML } from '../lib/blank-diagram.js'
import {
  isAutoSaveSnapshotValid,
  isExternalXmlDifferent,
  resolveAutoSaveTarget,
  shouldAutoSaveXml,
  shouldInspectExternalChange,
} from '../lib/autosave-guard.js'

const failures = []
const check = (name, fn) => {
  try {
    fn()
  } catch (error) {
    failures.push(`${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

check('existing file auto-save always locks to selected path, ignoring draftName changes', () => {
  const target = resolveAutoSaveTarget({
    mode: 'editor',
    root: '/proj',
    selected: 'images/diagram-auto.drawio',
    drafting: false,
    draftName: 'other-normal-file.drawio',
    imageDir: 'images',
    editorOpen: true,
    editorReady: true,
    draftLoaded: true,
    showSource: false,
  })
  assert.deepEqual(target, { path: 'images/diagram-auto.drawio', wasNew: false })
})

check('existing file refuses auto-save until the new iframe finishes loading', () => {
  const target = resolveAutoSaveTarget({
    mode: 'editor',
    root: '/proj',
    selected: 'docs/arch.drawio',
    drafting: false,
    draftName: 'arch.drawio',
    imageDir: 'images',
    editorOpen: true,
    editorReady: false,
    draftLoaded: false,
    showSource: false,
  })
  assert.equal(target, null)
})

check('new draft refuses to auto-save over an already existing workspace file', () => {
  const target = resolveAutoSaveTarget({
    mode: 'editor',
    root: '/proj',
    selected: null,
    drafting: true,
    draftName: 'normal.drawio',
    imageDir: 'images',
    editorOpen: true,
    editorReady: true,
    draftLoaded: true,
    showSource: false,
    existingPaths: ['images/normal.drawio', 'docs/other.drawio'],
  })
  assert.equal(target, null)
})

check('new draft auto-saves to imageDir when path does not collide', () => {
  const target = resolveAutoSaveTarget({
    mode: 'editor',
    root: '/proj',
    selected: null,
    drafting: true,
    draftName: 'diagram-new.drawio',
    imageDir: 'images',
    editorOpen: true,
    editorReady: true,
    draftLoaded: true,
    showSource: false,
    existingPaths: ['images/normal.drawio'],
  })
  assert.deepEqual(target, { path: 'images/diagram-new.drawio', wasNew: true })
})

check('snapshot invalidates immediately when user switches to another file mid-export', () => {
  const snapshot = {
    sessionId: 3,
    editorNonce: 5,
    mode: 'editor',
    root: '/proj',
    path: 'images/diagram-auto.drawio',
    wasNew: false,
  }
  assert.equal(isAutoSaveSnapshotValid(snapshot, {
    sessionId: 3,
    editorNonce: 5,
    root: '/proj',
    selected: 'images/diagram-auto.drawio',
    editorOpen: true,
    showSource: false,
  }), true)

  // Session bumped by openFile('docs/normal.drawio')
  assert.equal(isAutoSaveSnapshotValid(snapshot, {
    sessionId: 4,
    editorNonce: 6,
    root: '/proj',
    selected: 'docs/normal.drawio',
    editorOpen: true,
    showSource: false,
  }), false)

  // Even if sessionId were unchanged, selected mismatch blocks the write
  assert.equal(isAutoSaveSnapshotValid(snapshot, {
    sessionId: 3,
    editorNonce: 5,
    root: '/proj',
    selected: 'docs/normal.drawio',
    editorOpen: true,
    showSource: false,
  }), false)
})

check('new-draft snapshot invalidates if a normal file is opened before save lands', () => {
  const snapshot = {
    sessionId: 1,
    editorNonce: 1,
    mode: 'editor',
    root: '/proj',
    path: 'images/diagram-abc.drawio',
    wasNew: true,
  }
  assert.equal(isAutoSaveSnapshotValid(snapshot, {
    sessionId: 1,
    editorNonce: 1,
    root: '/proj',
    selected: 'docs/normal.drawio',
    editorOpen: true,
    showSource: false,
  }), false)
})

check('source-mode auto-save snapshot invalidates when switching file or opening editor', () => {
  const snapshot = {
    sessionId: 2,
    editorNonce: 0,
    mode: 'source',
    root: '/proj',
    path: 'a.drawio',
    wasNew: false,
  }
  assert.equal(isAutoSaveSnapshotValid(snapshot, {
    sessionId: 2,
    editorNonce: 0,
    root: '/proj',
    selected: 'a.drawio',
    editorOpen: false,
    showSource: true,
  }), true)
  assert.equal(isAutoSaveSnapshotValid(snapshot, {
    sessionId: 2,
    editorNonce: 1,
    root: '/proj',
    selected: 'a.drawio',
    editorOpen: true,
    showSource: true,
  }), false)
})

check('shouldAutoSaveXml skips blank drafts, last-saved XML, and post-load editor baseline', () => {
  assert.equal(shouldAutoSaveXml({
    xml: BLANK_DIAGRAM_XML,
    lastSavedXml: '',
    baselineXml: null,
    wasNew: true,
    blankXml: BLANK_DIAGRAM_XML,
  }), false)

  // Editor re-serialized XML differs slightly from disk XML, but matches post-load baseline
  assert.equal(shouldAutoSaveXml({
    xml: '<mxfile host="app.diagrams.net"><diagram/></mxfile>',
    lastSavedXml: '<mxfile host="dsh-drawio"><diagram/></mxfile>',
    baselineXml: '<mxfile host="app.diagrams.net"><diagram/></mxfile>',
    wasNew: false,
    blankXml: BLANK_DIAGRAM_XML,
  }), false)

  // Real user edit differs from both lastSavedXml and baselineXml
  assert.equal(shouldAutoSaveXml({
    xml: '<mxfile host="app.diagrams.net"><diagram><mxCell id="2" value="edited"/></diagram></mxfile>',
    lastSavedXml: '<mxfile host="dsh-drawio"><diagram/></mxfile>',
    baselineXml: '<mxfile host="app.diagrams.net"><diagram/></mxfile>',
    wasNew: false,
    blankXml: BLANK_DIAGRAM_XML,
  }), true)
})

check('shouldInspectExternalChange ignores mtime bumps while local save is in flight or raced', () => {
  // Normal external change: no local save, same generation, newer mtime
  assert.equal(shouldInspectExternalChange({
    mtime: 2000,
    lastKnownMtime: 1000,
    localSaveInFlight: false,
    pollSaveGen: 3,
    currentSaveGen: 3,
  }), true)

  // Local save still in flight
  assert.equal(shouldInspectExternalChange({
    mtime: 2000,
    lastKnownMtime: 1000,
    localSaveInFlight: true,
    pollSaveGen: 3,
    currentSaveGen: 3,
  }), false)

  // Local save started/finished while poll was awaiting stat
  assert.equal(shouldInspectExternalChange({
    mtime: 2000,
    lastKnownMtime: 1000,
    localSaveInFlight: false,
    pollSaveGen: 3,
    currentSaveGen: 4,
  }), false)

  // Same or older mtime
  assert.equal(shouldInspectExternalChange({
    mtime: 1000,
    lastKnownMtime: 1000,
    localSaveInFlight: false,
    pollSaveGen: 3,
    currentSaveGen: 3,
  }), false)
})

check('isExternalXmlDifferent skips unchanged content even when mtime moved', () => {
  assert.equal(isExternalXmlDifferent({
    diskXml: '  <mxfile><diagram/></mxfile>  ',
    lastSavedXml: '<mxfile><diagram/></mxfile>',
    baselineXml: null,
  }), false)

  assert.equal(isExternalXmlDifferent({
    diskXml: '<mxfile host="app.diagrams.net"><diagram/></mxfile>',
    lastSavedXml: '<mxfile host="dsh-drawio"><diagram/></mxfile>',
    baselineXml: '<mxfile host="app.diagrams.net"><diagram/></mxfile>',
  }), false)

  assert.equal(isExternalXmlDifferent({
    diskXml: '<mxfile><diagram><mxCell id="9" value="agent"/></diagram></mxfile>',
    lastSavedXml: '<mxfile><diagram/></mxfile>',
    baselineXml: '<mxfile><diagram/></mxfile>',
  }), true)
})

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('autosave-guard ok')
