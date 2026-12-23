import { describe, expect, test, tier } from 'claude-code/testing'

import { blockHash, cells, failureLine, mermaidBlocks, sourcesOf } from '../hooks/diagram'

tier('user')

describe('diagram', () => {
  test('finds each closed mermaid block, not other fences or a block still streaming', async () => {
    const reply = 'Flow:\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n```ts\nconst x = 1\n```\n\n  ```mermaid\n  sequenceDiagram\n    A->>B: hi\n  ```\n\n```mermaid\ngraph LR\n  C-->'
    expect(mermaidBlocks(reply)).toEqual(['graph TD\n  A-->B', 'sequenceDiagram\n  A->>B: hi'])
    expect(mermaidBlocks('no diagram')).toEqual([])
  })

  test('a block shown inside a longer fence, and a fence of another language, is no diagram', async () => {
    expect(mermaidBlocks('Write it so:\n\n````markdown\n```mermaid\ngraph TD\n  A-->B\n```\n````')).toEqual([])
    expect(mermaidBlocks('```mermaid-config\n{}\n```')).toEqual([])
  })

  test('a block in a list keeps its title block at the start of the line, where mermaid reads it', async () => {
    const reply = '1. The flow:\n   ```mermaid\n   ---\n   title: Flow\n   ---\n   graph TD\n     A-->B\n   ```'
    expect(mermaidBlocks(reply)).toEqual(['---\ntitle: Flow\n---\ngraph TD\n  A-->B'])
  })

  test('names a block by its source and sizes a picture in cells', async () => {
    expect(blockHash('graph TD\n  A-->B')).toMatch(/^[0-9a-f]{8}$/)
    expect(blockHash('graph TD\n  A-->B')).not.toBe(blockHash('graph TD\n  A-->C'))
    expect(cells({ width: 800, height: 400 }, 100)).toEqual({ columns: 100, rows: 25 })
    expect(cells({ width: 300, height: 900 }, 100)).toEqual({ columns: 20, rows: 30 })
  })

  test('a reply carries at most 2 MiB of pictures itself and names the file of the rest', async () => {
    const picture = (file: string, bytes: number) => ({ file, base64: 'A'.repeat(Math.ceil(bytes / 3) * 4), size: { width: 8, height: 8 } })
    const [big, small, over] = [picture('/t/big.png', 1_500_000), picture('/t/small.png', 300_000), picture('/t/over.png', 2_100_000)]
    expect(sourcesOf([big, big, small])).toEqual([{ png: big.base64 }, { file: '/t/big.png', format: 'png' }, { png: small.base64 }])
    expect(sourcesOf([over])).toEqual([{ file: '/t/over.png', format: 'png' }])
  })

  test('shows the line of an mmdc failure that names the error', async () => {
    expect(failureLine('\nGenerating single mermaid chart\nError: Parse error on line 2:\n...')).toBe('Error: Parse error on line 2:')
    expect(failureLine('killed')).toBe('killed')
    expect(failureLine('')).toBe('no output')
  })
})
