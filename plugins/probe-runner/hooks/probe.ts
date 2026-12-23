/** What a probe is asked to run, read from the command's words or the tool's input, and the texts the mod writes. */

export const DEFAULT_MODEL = 'sonnet'

/** A probe run: the plugins to load (names or paths), the steps in order, and the model. */
export type Probe = { plugins: string[]; steps: string[]; model: string }

export const USAGE = 'expects [--model <model>] <plugin>[,<plugin>...] <step> [;; <step> ...], a plugin by its name under plugins/ or by its path'

/** Splits the command's words: `--model m` first when given, the plugin list, then the steps joined by `;;`. */
export function parseArgs(args: string): Probe | string {
  const words = args.trim().split(/\s+/)
  let model = DEFAULT_MODEL
  if (words[0] === '--model') {
    model = words[1] ?? ''
    words.splice(0, 2)
  }
  const [list = '', ...rest] = words
  const steps = rest.join(' ').split(';;').map(s => s.trim()).filter(s => s !== '')
  const plugins = list.split(',').filter(p => p !== '')
  if (model === '' || plugins.length === 0 || steps.length === 0) return USAGE
  return { plugins, steps, model }
}

/** The tool's input, checked; a string names what is wrong. */
export function probeOf(input: Record<string, unknown>): Probe | string {
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : [])
  const plugins = strings(input.plugins)
  const steps = strings(input.steps)
  if (plugins.length === 0) return 'plugins is required: at least one plugin name or path'
  if (steps.length === 0) return 'steps is required: at least one prompt or slash command'
  return { plugins, steps, model: typeof input.model === 'string' && input.model !== '' ? input.model : DEFAULT_MODEL }
}

/** Where a plugin named by `name` lives: a path as given (relative to `cwd`), or `<root>/plugins/<name>`. */
export function pluginDir(name: string, root: string, cwd: string, home: string): string {
  if (name.startsWith('~/')) return `${home}/${name.slice(2)}`
  if (name.startsWith('/')) return name
  return name.includes('/') ? `${cwd}/${name}` : `${root}/plugins/${name}`
}

/** The script's argument vector. Each value stands behind its `=`, so a step such as `--help` is no option of the script. */
export function scriptArgv(script: string, probe: Probe, dirs: readonly string[]): string[] {
  return ['python3', script, `--model=${probe.model}`, ...dirs.map(d => `--plugin-dir=${d}`), ...probe.steps.map(s => `--step=${s}`)]
}

export const TOOL_NAME = 'probe'

export const TOOL_DESCRIPTION = [
  'Live-check plugins in a fresh Claude Code session: a temp git repository, tmux, only the given plugins loaded, and the steps typed one after another, each after the one before finished.',
  'Answers with the final pane text, the transcript (with the context hooks added) and what it deleted afterwards. Stops after 9 minutes, and at a question or a menu that waits for an answer. The plugins start with no stored settings.',
  'Leave out a step that saves a setting of Claude Code itself (/model, /effort, /config): it saves it in the settings of the person.',
  'Call it after you change a mod, before you report the work done, when `claude plugin test` cannot show the behavior: what the pane draws, the order of hooks in a real session, or what a real model does with a note.',
].join(' ')

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    plugins: { type: 'array', items: { type: 'string' }, description: 'Names under plugins/, or paths.' },
    steps: { type: 'array', items: { type: 'string' }, description: 'Prompts and slash commands, one line each, in order.' },
    model: { type: 'string', description: `${DEFAULT_MODEL} by default.` },
  },
  required: ['plugins', 'steps'],
}
