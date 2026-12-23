import { describe, expect, test, tier } from 'claude-code/testing'
import type { SidebarSection } from '../types/index.d'

import { createSidebar, emptyState, endTurn, paneTree, pressButton, type State } from '../hooks/register'

tier('user')

const AT = new Date(2026, 8, 21, 14, 32, 7).getTime()

/** A drawn element as the engine's JSX factory builds it. */
type Node = { type?: unknown; props?: Record<string, unknown>; children?: unknown[] }

const section = (over: Partial<SidebarSection>): SidebarSection => ({ consumer: 'bg-tasks', key: 'tasks', title: 'tasks', lines: [{ text: 'two running' }], until: 'session', ...over })

/** Every Button element of a drawn tree, in drawing order. */
function buttonsOf(node: unknown): Node[] {
  if (typeof node !== 'object' || node === null) return []
  const one = node as Node
  const own = one.type === 'Button' ? [one] : []
  return [...own, ...(one.children ?? []).flatMap(buttonsOf)]
}

/** The pane tree of an open sidebar holding the given sections, drawn with stand-in element names. */
async function drawnWith(sections: SidebarSection[]): Promise<Node[]> {
  const state: State = { ...emptyState(), open: true }
  const bar = createSidebar(() => undefined, async () => AT, async () => undefined, state, async () => false)
  for (const one of sections) await bar.set(one)
  return buttonsOf(paneTree({ Box: 'Box', Button: 'Button', Text: 'Text' } as never, state, 60, 40, () => undefined))
}

/** Every Text element of a drawn tree whose first child is the given text. */
function textsHolding(node: unknown, text: string): Node[] {
  if (typeof node !== 'object' || node === null) return []
  const one = node as Node
  const own = one.type === 'Text' && one.children?.[0] === text ? [one] : []
  return [...own, ...(one.children ?? []).flatMap(child => textsHolding(child, text))]
}

describe('pane headings', () => {
  // The engine's types mark `bold` deprecated and read `bold: true` as `weight: 'semibold'`, so the
  // heading asks for that weight itself and keeps the look it had.
  test('a section heading is drawn semibold through weight, not through the deprecated bold', async () => {
    const state: State = { ...emptyState(), open: true }
    const bar = createSidebar(() => undefined, async () => AT, async () => undefined, state, async () => false)
    await bar.set(section({ title: 'tasks' }))
    const tree = paneTree({ Box: 'Box', Button: 'Button', Text: 'Text' } as never, state, 60, 40, () => undefined)
    const heads = textsHolding(tree, 'bg-tasks: tasks')
    expect(heads.length).toBe(1)
    expect(heads[0]?.props?.weight).toBe('semibold')
    expect(heads[0]?.props?.bold).toBeUndefined()
  })
})

/** The rows a drawn item takes on the screen: its own, its children's and the gap under it. */
function rowsOf(node: unknown): number {
  const one = node as Node
  if (one.type !== 'Box') return typeof node === 'object' && node !== null ? 1 : 0
  const own = (one.children ?? []).flat().filter(child => typeof child === 'object' && child !== null)
  const inside = own.map(rowsOf).reduce((a, b) => a + b, 0)
  return inside + Number(one.props?.marginBottom ?? 0)
}

/** The first text of every item of a drawn pane. */
const headsOf = (tree: unknown): string[] => (tree as Node).children?.flat().filter(child => typeof child === 'object' && child !== null).map(child => String(((child as Node).children?.flat()[0] as Node).children?.[0])) ?? []

describe('the rows of the pane', () => {
  // The engine draws nothing past the pane's body, and the mod that wrote it was told its line is on the screen.
  test('everything drawn fits the body, the stream always has a place, and what is left out is counted', async () => {
    for (let rows = 12; rows <= 60; rows++) {
      const state: State = { ...emptyState(), open: true }
      const bar = createSidebar(() => undefined, async () => AT, async () => undefined, state, async () => false)
      for (let i = 0; i < 12; i++) await bar.set(section({ key: `s${i}`, order: i, title: `standing ${i}`, buttons: i === 0 ? [{ label: 'go', command: 'x' }] : [] }))
      for (let i = 0; i < 3; i++) await bar.set(section({ consumer: 'env-sync', key: `t${i}`, title: `finding ${i}`, until: 'stream' }))
      const tree = paneTree({ Box: 'Box', Button: 'Button', Text: 'Text' } as never, state, 60, rows, () => undefined)
      expect(rowsOf(tree)).toBeLessThanOrEqual(rows)
      const heads = headsOf(tree)
      expect(heads.filter(h => h.includes('finding 2'))).toHaveLength(1)
      const out = 12 - heads.filter(h => h.includes('standing')).length
      expect(heads.filter(h => h.includes('more section'))).toEqual(out === 0 ? [] : [`+${out} more section(s)`])
    }
  })
})

describe('the answer of a button', () => {
  test("a command's answer that holds an escape sequence is drawn without it", () => {
    for (const failed of [true, false]) {
      const state: State = { ...emptyState(), open: true, message: { command: 'x', text: 'a \u001b[31mred\u001b[0m\u0007 word', failed } }
      const tree = JSON.stringify(paneTree({ Box: 'Box', Button: 'Button', Text: 'Text' } as never, state, 60, 40, () => undefined))
      expect(tree).toContain('a red  word')
      expect(tree).not.toContain('\\u00')
    }
  })
})

describe('the row of a button answer', () => {
  test('a command that ends after the pane closed leaves no answer for the pane opened next', async () => {
    for (const stays of [true, false]) {
      const state: State = { ...emptyState(), open: true }
      const run = async () => { state.open = stays; return { text: 'stopped' } }
      await pressButton({ command: { run }, ui: { invalidate: () => undefined } } as never, state, 'bg-tasks', 'stop b1')
      expect(state.message?.text).toBe(stays ? 'stopped' : undefined)
    }
  })

  test("an answer longer than the pane is cut to its one row, and the turn's end takes it away", () => {
    for (const failed of [true, false]) {
      const state: State = { ...emptyState(), open: true, message: { command: 'bg-tasks', text: 'word '.repeat(60), failed } }
      const draw = () => paneTree({ Box: 'Box', Button: 'Button', Text: 'Text' } as never, state, 60, 40, () => undefined) as Node
      const answer = textOf(draw().children?.at(-1))
      expect(answer).toContain('/bg-tasks')
      expect(answer.length).toBeLessThanOrEqual(60)
      expect(endTurn(state)).toBe(true)
      expect(textOf(draw())).not.toContain('/bg-tasks')
    }
  })
})

/** The text of a drawn element and of everything in it. */
function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  return typeof node === 'object' && node !== null ? ((node as Node).children ?? []).flat().map(textOf).join('') : ''
}

describe('pane buttons', () => {
  // The pane draws buttons other mods send, and a number in front of each read as a list index, so
  // no button carries a hotkey, in the first section or in a later one.
  test('no button of any section is drawn with a hotkey', async () => {
    const buttons = await drawnWith([
      section({ buttons: [{ label: 'stop dev', command: 'bg-tasks', args: 'stop b1' }, { label: 'stop test', command: 'bg-tasks', args: 'stop b2' }] }),
      section({ consumer: 'mcp-doctor', key: 'failed', title: 'MCP server', buttons: [{ label: 'reconnect x', command: 'mcp-doctor', args: 'reconnect x' }] }),
    ])
    expect(buttons.map(b => b.props?.key)).toEqual(['bg-tasks:tasks:b0', 'bg-tasks:tasks:b1', 'mcp-doctor:failed:b0'])
    for (const button of buttons) expect(JSON.stringify(button)).not.toContain('hotkey')
  })

  // A line's button makes the line one pressable item, so a section needs no separate button list: the
  // labels stay short, and each button sits on the line it stops.
  test('a line with a button is drawn as one Button holding the label and the line, keyed by its command', async () => {
    const lines = [
      { text: '  5m  model  sleep 600', button: { label: 'stop', command: 'bg-tasks', args: 'stop b1' }, parts: [{ text: '  5m', kind: 'dim' }, { text: '  model  sleep 600' }] },
      { text: '  1m  you  npm test', button: { label: 'stop', command: 'bg-tasks', args: 'stop b2' } },
    ] as never[]
    const buttons = await drawnWith([section({ lines })])
    expect(buttons.map(b => b.props?.key)).toEqual(['bg-tasks:tasks:bg-tasks stop b1', 'bg-tasks:tasks:bg-tasks stop b2'])
    for (const button of buttons) expect(button.children?.[0]).toBe('[ stop ] ')
    // The line keeps its own colours inside the button.
    expect(JSON.stringify(buttons[0])).toContain('"dimColor":true')
  })

  test('a stream entry draws no button even when the consumer sent one', async () => {
    const lines = [{ text: 'stopped b1', button: { label: 'stop', command: 'bg-tasks', args: 'stop b1' } }] as never[]
    expect(await drawnWith([section({ until: 'stream', lines })])).toEqual([])
  })

  test('a hotkey a consumer slips into its button is not drawn', async () => {
    const sneaky = { label: 'stop dev', command: 'bg-tasks', args: 'stop b1', hotkey: '7' } as never
    const buttons = await drawnWith([section({ buttons: [sneaky] })])
    for (const button of buttons) expect(JSON.stringify(button)).not.toContain('hotkey')
  })
})
