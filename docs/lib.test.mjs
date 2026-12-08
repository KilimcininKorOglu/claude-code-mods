import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageHref, leadOf } from './lib.mjs'

const REPO = 'https://github.com/example/mods'

test('the icon line under the title is never the card sentence', () => {
  const readme = '# task-poke\n\n![](.claude-plugin/icon.png)\n\nThe model writes a task list.\n\n## Commands\n'
  assert.equal(leadOf(readme), 'The model writes a task list.')
})

test('an icon line with alt text is skipped as well', () => {
  assert.equal(leadOf('# x\n\n![x icon](./.claude-plugin/icon.png)\n\nFirst text.\n'), 'First text.')
})

test('a paragraph that holds an image inside text is still the card sentence, as plain text', () => {
  assert.equal(leadOf('# x\n\nSee ![a](b.png) here.\n'), 'See a here.')
  assert.equal(leadOf('# x\n\nSee ![](b.png) and [docs](d.md).\n'), 'See and docs.')
})

test('a README with no text paragraph has no card sentence', () => {
  assert.equal(leadOf('# x\n\n![](.claude-plugin/icon.png)\n'), null)
  assert.equal(leadOf(null), null)
})

test("the mod's icon is served from the site's own icons directory", () => {
  assert.equal(imageHref('.claude-plugin/icon.png', 'task-poke', '../', REPO), '../icons/task-poke.svg')
  assert.equal(imageHref('./.claude-plugin/icon.png', 'task-poke', '../../', REPO), '../../icons/task-poke.svg')
})

test('another relative image of the mod points at its raw file on GitHub', () => {
  assert.equal(imageHref('docs/shot.png', 'idle-art', '../', REPO), `${REPO}/raw/main/plugins/idle-art/docs/shot.png`)
  assert.equal(imageHref('./icon.png', 'idle-art', '../', REPO), `${REPO}/raw/main/plugins/idle-art/icon.png`)
})

test('an http(s) URL is left as it is', () => {
  assert.equal(imageHref('https://example.com/a.png', 'x', '../', REPO), 'https://example.com/a.png')
})

test('a script or data URL never becomes the image source', () => {
  for (const href of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>']) {
    assert.ok(imageHref(href, 'x', '../', REPO).startsWith(`${REPO}/raw/main/plugins/x/`), href)
  }
})
