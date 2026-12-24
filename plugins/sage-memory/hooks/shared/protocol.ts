/**
 * The wire contract between the hooks module and the daemon. Pure types and constants, imported
 * by both sides.
 */

/**
 * Raised whenever a route or a payload changes shape; a daemon on another protocol is not used.
 * 2: `remember` answers `similar` without writing, and its answer has no `nearDuplicate`.
 * 3: `/remind/global` with `sessionId` and `loop` answers only the rules that loop's context was not
 *    reminded of yet or that changed since; an older daemon would answer every rule at every prompt.
 * 4: `/remind/prompt` reads `blockCount`, the number of memories the prompt block holds, which bounds
 *    how many memories a name may single out; an older daemon would ignore it.
 * 5: `/memory/dated`, `/memory/redate` and `/memory/redate-failed` take the write day out of old
 *    memory texts; an older daemon has no such routes.
 * 6: `/memory/live` answers which of the named ids are live in a scope's store; an older daemon has
 *    no such route.
 * 7: `/project/owner` answers the project whose store a session's folder uses; an older daemon has
 *    no such route.
 * 8: `glob` anchors, `/remind/tools` answers `held` and `glob` (and takes `glob` and `globOnly`), and
 *    `/memory/held` logs held memories; an older daemon refuses the anchor and has no such route.
 * 9: `trigger` anchors and `/remind/trigger`; an older daemon refuses the anchor and has no such route.
 * 10: the cross-project scope and store label are `global`, not `user`, also in the `global` field
 *    of the answers that cover both stores; an older daemon refuses the scope.
 * 11: the `file` and `symbol` scopes are gone and schema 4 turns their rows into project ones; an
 *    older daemon would read and write a scope this one refuses.
 * 12: `/context/audience` keeps the role and mode a subagent loop was spawned with, and
 *    `/remind/audience` answers that loop's audience memories its context lacks; an older daemon has
 *    no such routes.
 * 13: `/webui/start` opens the browser UI listener on 127.0.0.1 and answers its port; an older
 *    daemon has no such route.
 * 14: a store whose `project.json` cannot be read is left out instead of failing every project,
 *    and `/memory/stats` answers why in `skipped`; an older daemon answers no such field.
 * 15: `/audit` with `memoryId` answers only the rows about that memory; an older daemon would answer
 *    the newest rows of every memory.
 * 16: a `trigger` anchor's `match`, and `/remind/trigger` with `gate` and `inputs`; an older daemon
 *    refuses the anchor and would answer the check before a call with every rule of the tool.
 * 17: `/remind/command` ranks the memories of the files and commands a Bash call names; an older
 *    daemon has no such route.
 * 18: `/memory/history`, `/memory/unreachable` and `/candidates/reviews`, and `/memory/stats` counts the
 *    open reviews in `reviews`; an older daemon has no such routes and no such field.
 */
export const PROTOCOL = 18

/** What `GET /hello` answers without a token: enough to tell that a daemon runs, and which build. */
export type Hello = {
  name: 'sage-memory'
  version: string
  protocol: number
  pid: number
  startedAt: string
}

/** The envelope every other route answers in. */
export type Reply<T> = { ok: true; value: T } | { ok: false; error: string }

/**
 * The project a request is about: the key of its store directory, a name to show, the root the
 * session works in (anchor paths are relative to it), and the git common dir the key comes from.
 */
export type ProjectRef = { key: string; name: string; root: string; commonDir: string }

/** The largest request body the daemon reads. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024

/** The embedding model and the package that runs it; `/sage-memory setup` installs both. */
export const EMBED_MODEL = 'Xenova/paraphrase-multilingual-mpnet-base-v2'
export const TRANSFORMERS_VERSION = '4.3.2'

/**
 * The daemon's embeddings: `off` until setup installed the runtime, `available` until the first
 * use loads the model, `failed` with the reason when loading or embedding failed. In every state
 * but `ready` a search reads the text index alone.
 */
export type EmbedState =
  | { state: 'off' }
  | { state: 'available' }
  | { state: 'loading' }
  | { state: 'ready'; modelId: string; dims: number }
  | { state: 'failed'; error: string }

export type SetupStep = 'install' | 'download' | 'index'

/** The setup job: install the package, download the model, then embed the memories of every store. */
export type SetupJob =
  | { state: 'idle' }
  | { state: 'running'; step: SetupStep; detail: string; startedAt: string }
  | { state: 'done'; indexed: number; startedAt: string; finishedAt: string }
  | { state: 'failed'; step: SetupStep; error: string; startedAt: string; finishedAt: string }

/** What `/embed/status` answers. */
export type EmbedStatus = { embedding: EmbedState; setup: SetupJob }

/** What `POST /status` answers. */
export type Status = { pid: number; version: string; protocol: number; uptimeMs: number; stores: string[]; embedding: EmbedState }

/** What `server.json` holds while a daemon owns the socket: the owner, and the token every route but `/hello` needs. */
export type ServerFile = { pid: number; version: string; protocol: number; token: string; startedAt: string }

/**
 * The one line `daemon/launch.ts` prints. `started` is false when a daemon already answered;
 * `replaced` is the older daemon a launch stopped: an older version, or one of another protocol.
 */
export type Launch = { ready: true; started: boolean; hello: Hello; replaced?: Hello } | { ready: false; error: string; log?: string }
