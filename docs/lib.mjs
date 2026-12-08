// Pure helpers of the site build, kept apart from build.mjs so they can be tested without building the site.

/** A paragraph made of images alone, such as the icon line under a README's title. */
const IMAGES_ONLY = /^(?:!\[[^\]]*\]\([^)]*\)\s*)+$/

/** The mod's icon as a README names it; the site serves the SVG source instead of the PNG. */
const ICON = /^(?:\.\/)?\.claude-plugin\/icon\.png$/

/** The Turkish card sentence: the first text paragraph of the mod's Turkish README, as plain text. */
export function leadOf(readme) {
  if (readme === null) return null
  const paragraph = readme.replace(/^#[^\n]*\n/, '').split(/\n\s*\n/).map(p => p.trim())
    .find(p => p !== '' && !p.startsWith('#') && !IMAGES_ONLY.test(p))
  if (paragraph === undefined) return null
  return paragraph.replace(/\s+/g, ' ').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*]/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * A README image, rewritten for the site: the mod's icon becomes the copy under site/icons/ (`root` is the
 * path back to the site root), another file of the mod its raw file on GitHub, and an http(s) URL stays.
 * Any other scheme (javascript:, data:) ends up inside the GitHub path, never as the image's own URL.
 */
export function imageHref(href, mod, root, repo) {
  if (/^https?:\/\//.test(href)) return href
  if (ICON.test(href)) return `${root}icons/${mod}.svg`
  return `${repo}/raw/main/plugins/${mod}/${href.replace(/^\.\//, '')}`
}
