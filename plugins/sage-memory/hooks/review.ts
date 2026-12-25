/**
 * The questions `/sage-memory review` asks about each open review, and what an answer means. Pure
 * code; `register.tsx` opens the dialogs and sends the decisions.
 */
import type { Line } from './link'
import { CONTRADICTED, type Decision, type Memory, type OpenReview } from './shared/model'
import { cutAt } from './shared/text'

/** A dialog takes four options at most, so a pair is left open with a typed text and its question says so. */
const PAIR_OPTIONS = ['Keep the first', 'Keep the second', 'Keep both', 'Delete both'] as const
const SINGLE_OPTIONS = ['Keep it', 'Delete it', 'Ask later'] as const

/** The daemon's reasons for a review of one memory, in words. */
const REASONS: Record<string, string> = {
  confidence_low: 'its confidence is low',
  freshness_low: 'it has been stale for a long time',
  expires_at_passed: 'its end date has passed',
}

/** A memory written before the length limit can be long; the dialog shows this much of it. */
const SHOWN_CHARS = 600

function shown(memory: Memory): string {
  return `(${memory.scope}, ${memory.createdAt.slice(0, 10)}) ${cutAt(memory.text.replace(/\s+/g, ' '), SHOWN_CHARS)}`
}

/** The reason of a review asked about one memory; a contradiction gets here only when its other memory is gone. */
function reasonText(reason: string): string {
  if (CONTRADICTED.test(reason)) return 'the memory it contradicted is gone'
  return (Object.hasOwn(REASONS, reason) ? REASONS[reason] : undefined) ?? reason
}

export type Question = { text: string; options: readonly string[] }

/** The dialog of one review: both texts of a contradiction, or the one memory with the reason of its review. */
export function questionOf(review: OpenReview): Question {
  const { memory, other, candidate } = review
  if (other !== undefined) {
    return { text: `These two memories cannot both be true.\n\nFirst ${shown(memory)}\n\nSecond ${shown(other)}\n\nTo decide later, type anything as your own answer.\n\nWhich one is right?`, options: PAIR_OPTIONS }
  }
  return { text: `This memory needs your decision: ${reasonText(candidate.reviewReason ?? 'a check asked for it')}.\n\n${shown(memory)}\n\nShould it stay?`, options: SINGLE_OPTIONS }
}

/** What an answer decides: the review's own decision, a second memory to delete, and the memories that stay. */
export type Choice = { decision: Decision; reason: string; drop?: Memory; kept: Memory[] }

/** The choice an answer stands for; undefined leaves the review open, as "Ask later" and a typed text do. */
export function choiceOf(review: OpenReview, answer: string): Choice | undefined {
  const { memory, other } = review
  if (other === undefined) {
    if (answer === 'Keep it') return { decision: 'keep', reason: 'the person kept it', kept: [memory] }
    return answer === 'Delete it' ? { decision: 'delete', reason: 'the person deleted it', kept: [] } : undefined
  }
  if (answer === 'Keep the first') return { decision: 'keep', reason: `the person kept it over ${other.id}`, drop: other, kept: [memory] }
  if (answer === 'Keep the second') return { decision: 'delete', reason: `the person kept ${other.id} over it`, kept: [other] }
  if (answer === 'Delete both') return { decision: 'delete', reason: `the person kept neither it nor ${other.id}`, drop: other, kept: [] }
  return answer === 'Keep both' ? { decision: 'keep', reason: `the person kept it and ${other.id}`, kept: [memory, other] } : undefined
}

export function waitingText(count: number): string {
  return `${count} ${count === 1 ? 'review waits' : 'reviews wait'} for your decision`
}

/** The section's line of the open reviews, whose button asks them; none without one. */
export function reviewLines(count: number): Line[] {
  if (count === 0) return []
  return [{ text: waitingText(count), kind: 'warn', button: { label: 'review', command: 'sage-memory', args: 'review' } }]
}

/** The line a run ends with; `stopped` says why it ended before the last question. */
export function reviewedText(decided: number, open: number, stopped: string | undefined): string {
  const counts = `reviews: ${decided} decided, ${open} still open`
  return stopped === undefined ? counts : `${counts}; the questions stopped: ${stopped}`
}
