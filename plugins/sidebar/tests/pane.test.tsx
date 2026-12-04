import { describe, expect, test, tier } from 'claude-code/testing'
import type { SidebarSection } from '../types/index.d'

import { createSidebar, paneTree, type State } from '../hooks/register'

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
  const state: State = { board: new Map(), stream: [], skip: 0, written: 0, open: true, dir: '', project: '' }
  const bar = createSidebar(() => undefined, async () => AT, async () => undefined, state)
  for (const one of sections) await bar.set(one)
  return buttonsOf(paneTree({ Box: 'Box', Button: 'Button', Text: 'Text' } as never, state, 60, 40, () => undefined))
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

  test('a hotkey a consumer slips into its button is not drawn', async () => {
    const sneaky = { label: 'stop dev', command: 'bg-tasks', args: 'stop b1', hotkey: '7' } as never
    const buttons = await drawnWith([section({ buttons: [sneaky] })])
    for (const button of buttons) expect(JSON.stringify(button)).not.toContain('hotkey')
  })
})
