import { describe, expect, test, tier } from 'claude-code/testing'

import { PLAYWRIGHT_TOOL, withoutEcho } from '../hooks/playwright'

tier('user')

// Captured from Playwright MCP on this machine: a click, and a run_code call whose result holds a code fence.
const CLICK = "### Ran Playwright code\n```js\nawait page.getByRole('link', { name: 'Issues' }).click();\n```\n### Page\n- Page URL: https://github.com/redhat-et/ripwire/issues\n- Page Title: Issues\n### Snapshot\n- [Snapshot](.playwright-mcp/page-2026-09-26T09-26-54-071Z.yml)"
const RUN = '### Result\n{"a":1}\n### Ran Playwright code\n```js\nawait (async (page) => {\n  // ### not a heading\n  return 1;\n})(page);\n```\n### Page\n- Page URL: https://dnscheck.tr/admin/login\n### Events\n- New console entries: .playwright-mcp/console.log#L2-L7'
const TAIL = "### Page\n- Page URL: https://x.test/\n### Ran Playwright code\n```js\nawait page.close()\n```"

describe('playwright', () => {
  test('drops the code echo and keeps every other section', () => {
    expect(withoutEcho(CLICK)).toBe('### Page\n- Page URL: https://github.com/redhat-et/ripwire/issues\n- Page Title: Issues\n### Snapshot\n- [Snapshot](.playwright-mcp/page-2026-09-26T09-26-54-071Z.yml)')
    expect(withoutEcho(RUN)).toBe('### Result\n{"a":1}\n### Page\n- Page URL: https://dnscheck.tr/admin/login\n### Events\n- New console entries: .playwright-mcp/console.log#L2-L7')
    expect(withoutEcho(TAIL)).toBe('### Page\n- Page URL: https://x.test/\n')
    expect(withoutEcho('### Result\nno echo')).toBe('### Result\nno echo')
  })

  test('names the browser tools of the plugin and of a plain MCP server, and nothing else', () => {
    const names = ['mcp__plugin_playwright_playwright__browser_click', 'mcp__playwright__browser_navigate', 'mcp__ripwire__grep', 'Bash']
    expect(names.filter(n => PLAYWRIGHT_TOOL.test(n))).toEqual(names.slice(0, 2))
  })

  test('a Playwright result reaches the model without the echo, blocks and joined text alike, an error kept', async ($, on) => {
    on('store.get', () => ({ value: undefined }))
    on('tool.call', { tool: /^mcp__plugin_playwright_playwright__browser_click$/ }, () => ({ result: [{ type: 'text', text: CLICK }], text: CLICK, isError: true }) as never)
    const r = (await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_click', target: 'e1' } as never)) as unknown as { result: { text: string }[]; text: string; isError: boolean }
    expect(r.text).toBe(withoutEcho(CLICK))
    expect(r.result[0]?.text).toBe(withoutEcho(CLICK))
    expect(r.isError).toBe(true)
  })

  // AGENTS.md rule 1: a mod that is off rewrites no tool result.
  test('a Playwright result reaches the model as it came while the mod is off', async ($, on) => {
    on('store.get', (_, e) => ({ value: e.key === 'enabled' ? false : undefined }))
    on('tool.call', { tool: /^mcp__plugin_playwright_playwright__browser_click$/ }, () => ({ result: [{ type: 'text', text: CLICK }], text: CLICK }) as never)
    const r = (await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_click', target: 'e1' } as never)) as unknown as { result: { text: string }[]; text: string }
    expect(r.text).toBe(CLICK)
    expect(r.result[0]?.text).toBe(CLICK)
  })

  // AGENTS.md rule 8: a settings read that fails never takes the call down; it runs once, unchanged, and the failure is said once.
  test('a Playwright call whose settings cannot be read runs once, reaches the model as it came, and the failure is said once', async ($, on) => {
    const logs: string[] = []
    let runs = 0
    on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
    on('store.get', () => { throw new Error('store is gone') })
    on('tool.call', { tool: /^mcp__plugin_playwright_playwright__browser_click$/ }, () => { runs++; return { result: [{ type: 'text', text: CLICK }], text: CLICK } as never })
    for (const target of ['e1', 'e2']) {
      const r = (await $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_click', target } as never)) as unknown as { text: string }
      expect(r.text).toBe(CLICK)
    }
    expect(runs).toBe(2)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^the Playwright result step failed, no implementation for store\.get/)
  })

  test('a Playwright call that fails beneath the mod reaches the caller as it came, with no line from the mod', async ($, on) => {
    const logs: string[] = []
    on('ui.log', (_, e) => { logs.push(e.text); return { value: undefined } })
    on('store.get', () => ({ value: undefined }))
    on('tool.call', { tool: /^mcp__plugin_playwright_playwright__browser_click$/ }, () => { throw new Error('the browser is gone') })
    const calling = $.tool.call({ tool: 'mcp__plugin_playwright_playwright__browser_click', target: 'e1' } as never)
    await expect(calling).rejects.toThrow(/^no implementation for tool\.call/)
    expect(logs).toEqual([])
  })
})
