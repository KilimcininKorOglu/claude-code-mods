/** The models a fresh install routes to: plan mode on Fable, every other mode on Opus. */
export const DEFAULT_PLAN = 'fable'
export const DEFAULT_CODE = 'opus'

/** The aliases Claude Code resolves through `ANTHROPIC_DEFAULT_<ALIAS>_MODEL`. */
export const ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const

/** The environment variable that names the model behind an alias. */
export const envName = (alias: string): string => `ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`

const MODEL_NAME = /^[a-z0-9][a-z0-9.\-[\]]{0,99}$/i

/** The model a `/plan-split plan|code <model>` names, or an error text when it is not a model name. */
export function parseModel(text: string): { model: string } | { error: string } {
  const model = text.trim()
  if (model === '') return { error: 'expects a model: an alias (fable, opus, sonnet, haiku) or a model id' }
  if (!MODEL_NAME.test(model)) return { error: `"${model.slice(0, 40)}" is not a model name` }
  return { model }
}

/** A stored model setting: a model name, else the default. */
export function storedModel(value: unknown, fallback: string): string {
  return typeof value === 'string' && MODEL_NAME.test(value) ? value : fallback
}

/** Settings the turn.step hook routes from, as the last read of the store and the environment left them. */
export type Route = { plan: string; code: string; env: Readonly<Record<string, string | undefined>> }

/** The longest pinned model id or ARN an alias env var may hold; anything longer reads as unset. */
const ENV_MODEL_MAX = 200

/**
 * The id an alias env var holds, when it is usable. A Bedrock id (`…-v1:0`), a Vertex id (`…@date`) and an
 * inference-profile ARN all pass, so the value is not checked against MODEL_NAME. An empty, oversized, or
 * whitespace- or control-character-bearing value is hostile input and reads as unset, so the bare alias is
 * used instead of sending that value as the model of every request and filling the section and the log.
 */
function envModel(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0 || value.length > ENV_MODEL_MAX) return undefined
  return /[\s\u0000-\u001f\u007f]/.test(value) ? undefined : value
}

/** The model id behind a setting: an alias with its environment variable set reads as that id. */
export function resolved(model: string, env: Route['env']): string {
  const lower = model.toLowerCase()
  if (!(ALIASES as readonly string[]).includes(lower)) return model
  return envModel(env[envName(lower)]) ?? lower
}

/**
 * The model a main-loop request goes to in a permission mode: the plan model in `plan`, the code model
 * in any other mode, and undefined while no mode is known, so the request keeps the session's model.
 */
export function routeFor(mode: string | undefined, route: Route): string | undefined {
  if (mode === undefined) return undefined
  return resolved(mode === 'plan' ? route.plan : route.code, route.env)
}

/** The note the model reads beside a prompt that started plan mode, because the engine's own note comes a request later. */
export const PLAN_NOTE = 'plan-split entered plan mode for this prompt because it starts with "planla". Plan mode is on: do not edit files or run any command that changes the system, only read and research, then write the plan.'

/** A prompt that starts with the word `planla`; a longer word such as `planlama` or `planlaş` does not match. */
const PLAN_WORD = /^\s*planla(?![\p{L}\p{N}_])/iu

/**
 * The text a trigger reads: the prompt as written. A slash command carries none, so what its argument holds
 * never starts plan mode.
 */
export function planTriggerText(text: string, command: { name: string; args: string } | undefined): string | undefined {
  return command === undefined ? text : undefined
}

/** Whether a text starts with the word `planla`, any case, after leading space. */
export const startsWithPlanla = (text: string): boolean => PLAN_WORD.test(text)

/** The permission mode a classic hook input carries for the main loop; a subagent's input names none. */
export function mainLoopMode(input: { permission_mode?: string; agent_id?: string }): string | undefined {
  return input.agent_id === undefined ? input.permission_mode : undefined
}

/** How the sidebar colours a line or a part of one. */
type Tone = 'ok' | 'warn' | 'error' | 'dim'
export type Part = { text: string; kind?: Tone }
/** A line; `parts` colour pieces of it, and `text` holds the whole line for a sidebar that draws no parts. */
export type Line = { text: string; kind?: Tone; parts?: Part[] }

/** The section: which model each side names, and which one the main loop runs on now. */
export function sectionLines(route: Route, mode: string | undefined, model: string | undefined): Line[] {
  const sides: Line = { text: `plan ${route.plan} · code ${route.code}`, kind: 'dim' }
  if (mode === undefined || model === undefined) return [{ text: 'waiting for the first prompt', kind: 'dim' }, sides]
  const side = mode === 'plan' ? 'plan' : 'code'
  const parts: Part[] = [{ text: `${side} · ` }, { text: model, kind: 'ok' }]
  return [{ text: parts.map(p => p.text).join(''), parts }, sides]
}

/** The transcript line a switch writes while the sidebar is closed. */
export const switchText = (mode: string, model: string): string => `${mode} mode: the main loop runs on ${model}`
