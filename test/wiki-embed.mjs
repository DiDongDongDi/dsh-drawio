/**
 * Obsidian embed naming and the SVG content attribute (see wiki-embed.ts).
 */
import assert from 'node:assert/strict'
import { parseImageDir } from '../lib/index.js'
import { mxfileFromEmbeddedSvg } from '../lib/embedded-svg.js'
import { embedMxfileInSvg, wikiEmbed, wikiRelativePath, wikiSvgFileName } from '../lib/wiki-embed.js'

const failures = []
const check = (name, fn) => {
  try {
    fn()
    console.log('ok', name)
  } catch (error) {
    failures.push(`${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

check('imageDir defaults and rejects escapes', () => {
  assert.equal(parseImageDir(undefined), 'images')
  assert.equal(parseImageDir('  assets/diagrams/ '), 'assets/diagrams')
  assert.equal(parseImageDir('../secret'), 'images')
  assert.equal(parseImageDir('/etc'), 'images')
  assert.equal(parseImageDir('C:/windows'), 'images')
  assert.equal(parseImageDir('https://evil'), 'images')
})

check('a drawio path becomes one svg file name', () => {
  assert.equal(wikiSvgFileName('docs/登录流程.drawio', ''), '登录流程.drawio.svg')
  assert.equal(wikiSvgFileName('images/登录流程.drawio.svg', ''), '登录流程.drawio.svg')
  assert.equal(wikiSvgFileName(null, 'diagram.drawio'), 'diagram.drawio.svg')
  assert.equal(wikiSvgFileName(null, ''), 'diagram.drawio.svg')
})

check('the embed names the file, and the path stays under imageDir', () => {
  const name = wikiSvgFileName('docs/flow.drawio', '')
  assert.equal(wikiEmbed(name), '![[flow.drawio.svg]]')
  assert.equal(wikiRelativePath('images', name), 'images/flow.drawio.svg')
  assert.equal(wikiRelativePath('../x', name), 'images/flow.drawio.svg')
})

check('the saved svg still carries the mxfile', () => {
  const mxfile = '<mxfile><diagram name="Page-1">abc</diagram></mxfile>'
  const svg = embedMxfileInSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>', mxfile)
  assert.equal(mxfileFromEmbeddedSvg(svg), mxfile)
})

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('wiki-embed: ok')
