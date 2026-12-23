import { expect, test, tier } from 'claude-code/testing'
import Scene, { type SceneProps } from '../hooks/scene'

tier('user')

/** A surface that keeps the state and the timer, and counts how often the module asks to be drawn. */
function surfaceOf(): { surface: unknown; tick: () => void; draws: () => number } {
  let draws = 0
  let tick = (): void => {}
  const surface = {
    elements: { Box: 'Box', Text: 'Text' },
    state: undefined as unknown,
    setState(next: unknown): void {
      surface.state = next
      draws += 1
    },
    every(_: number, fn: () => void): () => void {
      tick = fn
      return () => {}
    },
    post(): void {},
  }
  return { surface, tick: () => tick(), draws: () => draws }
}

// A redraw of the terminal is what the animation costs, and a fire changes ten times a second.
test('only a picture that changed is drawn', () => {
  const s = surfaceOf()
  const props: SceneProps = { style: 'fire', seed: 7, width: 40, height: 6 }
  Scene(props, s.surface as never)
  const before = s.draws()
  // 100 ticks of 16 ms: 1.6 seconds, 16 changes of the heat.
  for (let i = 0; i < 100; i++) s.tick()
  expect(s.draws() - before).toBe(16)
})
