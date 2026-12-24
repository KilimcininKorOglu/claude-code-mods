import { loopAudience, nextEpoch, setLoopAudience } from './contexts.ts'
import type { Embeddings } from './embeddings.ts'
import { opFor, placesOf } from './places.ts'
import { TRIGGER_EVENTS, type TriggerEvent } from '../hooks/shared/model.ts'
import { refused } from './errors.ts'
import { audienceAgain, globalRules, rankForCommand, rankForPrompt, rankForSubagent, rankForTools, rankForTrigger, type Readers } from './remind.ts'
import { flag, optionalCount, optionalString, optionalText, requiredString, stringList, type Body } from './request.ts'
import type { Route, Routes } from './routes.ts'
import { transaction, type Stores } from './stores.ts'

/**
 * The routes a reminder is ranked through, and the one that starts a loop's context over. A
 * ranking writes nothing; `/memory/reminded` records what the hooks module then sent.
 */

/** How many memories a reminder may carry at most, whatever its budget. */
const MAX_REMINDER = 50

/** A trigger request reads at most this many paths and this much edited text, a command request this much of the command, so no big call slows it. */
const MAX_TRIGGER_PATHS = 64
const MAX_TRIGGER_TEXT = 200_000

/** A check before a call reads at most this many of the call's texts. */
const MAX_TRIGGER_INPUTS = 64

/**
 * The stores as a reminder reads them (the project's, the user's, and the project stores above or
 * below the project, each with its own root), with the vector of `query` while embeddings are on;
 * `byPiece` adds the vectors of its lines and sentences, for a prompt or a task that can be a long paste.
 */
async function readersOf(stores: Stores, embeddings: Embeddings, body: Body, query: string, byPiece: boolean): Promise<Readers> {
  const places = placesOf(stores, body)
  const nested = places.nested()
  return {
    project: opFor(places, places.project),
    global: opFor(places, places.global),
    nested: nested.map(store => opFor(places, store)),
    sessionId: optionalString(body, 'sessionId'),
    loop: optionalString(body, 'loop'),
    semantic: await embeddings.semantic(query, [places.project, places.global, ...nested], byPiece),
  }
}

export function remindRoutes(stores: Stores, embeddings: Embeddings): Routes {
  const post = (handle: (body: Body) => unknown): Route => ({ method: 'POST', auth: true, handle: ({ body }) => handle(body) })
  const readers = (body: Body, query: string, byPiece = true): Promise<Readers> => readersOf(stores, embeddings, body, query, byPiece)
  return {
    '/remind/tools': post(async body => {
      const request = {
        paths: stringList(body, 'paths'),
        query: optionalText(body, 'query'),
        mutation: flag(body, 'mutation'),
        limit: optionalCount(body, 'limit', MAX_REMINDER) ?? 8,
        glob: flag(body, 'glob'),
        globOnly: flag(body, 'globOnly'),
      }
      return rankForTools(await readers(body, request.query, false), request)
    }),
    '/remind/command': post(async body => {
      const request = { command: requiredString(body, 'command').slice(0, MAX_TRIGGER_TEXT), cwd: requiredString(body, 'cwd') }
      return rankForCommand(await readers(body, '', false), request)
    }),
    '/remind/trigger': post(async body => {
      const event = requiredString(body, 'event')
      if (!(TRIGGER_EVENTS as readonly string[]).includes(event)) throw refused(`event is one of ${TRIGGER_EVENTS.join(', ')}`)
      const request = {
        event: event as TriggerEvent,
        tool: optionalString(body, 'tool'),
        paths: stringList(body, 'paths').slice(0, MAX_TRIGGER_PATHS),
        text: optionalText(body, 'text').slice(0, MAX_TRIGGER_TEXT),
        inputs: (body.inputs === undefined ? [] : stringList(body, 'inputs')).slice(0, MAX_TRIGGER_INPUTS),
        gate: flag(body, 'gate'),
      }
      return rankForTrigger(await readers(body, '', false), request)
    }),
    '/remind/prompt': post(async body => {
      const limit = optionalCount(body, 'limit', MAX_REMINDER) ?? 8
      // The hook sends how many memories its block carries; without it, the block is taken to carry the limit.
      const request = { query: requiredString(body, 'query'), limit, blockCount: optionalCount(body, 'blockCount', MAX_REMINDER) ?? limit }
      return rankForPrompt(await readers(body, request.query), request)
    }),
    '/remind/subagent': post(async body => {
      const request = {
        role: optionalString(body, 'role'),
        mode: optionalString(body, 'mode'),
        task: optionalText(body, 'task'),
        audienceLimit: optionalCount(body, 'audienceLimit', 100) ?? 20,
        taskLimit: optionalCount(body, 'taskLimit', MAX_REMINDER) ?? 8,
      }
      return rankForSubagent(await readers(body, request.task), request)
    }),
    '/remind/global': post(body => {
      const places = placesOf(stores, body)
      const sessionId = optionalString(body, 'sessionId')
      const loop = optionalString(body, 'loop')
      const context = sessionId === undefined || loop === undefined ? undefined : { project: opFor(places, places.project), sessionId, loop }
      return globalRules(opFor(places, places.global), context)
    }),
    '/remind/audience': post(body => {
      const places = placesOf(stores, body)
      const sessionId = requiredString(body, 'sessionId')
      const loop = requiredString(body, 'loop')
      const project = opFor(places, places.project)
      const readers = { project, global: opFor(places, places.global), nested: places.nested().map(store => opFor(places, store)), sessionId, loop }
      return audienceAgain(readers, loopAudience(project.store.db, sessionId, loop), optionalCount(body, 'limit', 100) ?? 20)
    }),
    '/context/audience': post(async body => {
      const places = placesOf(stores, body)
      const sessionId = requiredString(body, 'sessionId')
      const loop = requiredString(body, 'loop')
      const audience = { role: requiredString(body, 'role'), mode: optionalString(body, 'mode') }
      await transaction(places.project, () => setLoopAudience(opFor(places, places.project), sessionId, loop, audience))
      return { recorded: true }
    }),
    '/context/new': post(async body => {
      const places = placesOf(stores, body)
      const sessionId = requiredString(body, 'sessionId')
      const loop = requiredString(body, 'loop')
      return { epoch: await transaction(places.project, () => nextEpoch(opFor(places, places.project), sessionId, loop)) }
    }),
  }
}
