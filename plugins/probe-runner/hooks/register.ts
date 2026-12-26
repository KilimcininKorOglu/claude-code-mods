import type { EngineInterface, Register } from 'claude-code'
import { INPUT_SCHEMA, parseArgs, pluginDir, probeOf, scriptArgv, TOOL_DESCRIPTION, TOOL_NAME, type Probe } from './probe'

/** The most `$.process.run` waits. The script ends itself a minute earlier, so it can still report and clean up. */
const PROBE_MS = 600_000

/** `conversation` counts the conversations of this window: a /clear, a resume and a branch each begin one. */
type State = { conversation: number }

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * The root of the repository the session started in, or that directory itself where git names none. A git that
 * did not run (missing, or cut at its time limit) falls back too: a probe by path needs no root.
 */
async function projectRoot($: EngineInterface): Promise<string> {
  const start = await $.session.root()
  try {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: start, timeoutMs: 10_000 })
    return top.exitCode === 0 ? top.stdout.trim() : start
  } catch (err) {
    $.ui.log(`git did not run, so a plugin name is looked up under ${start}: ${messageOf(err)}`)
    return start
  }
}

/** The plugin directories, each checked for its manifest; a string names the first one missing. */
async function pluginDirs($: EngineInterface, probe: Probe): Promise<string[] | string> {
  const cwd = await $.session.cwd()
  const root = await projectRoot($)
  const home = (await $.env.get('HOME')) ?? ''
  const dirs = probe.plugins.map(p => pluginDir(p, root, cwd, home))
  for (const dir of dirs) {
    if (!(await $.fs.exists(`${dir}/.claude-plugin/plugin.json`))) return `no plugin at ${dir}: it has no .claude-plugin/plugin.json`
  }
  return dirs
}

/** Runs one probe and answers its report, or why it did not run. */
async function runProbe($: EngineInterface, probe: Probe): Promise<string> {
  try {
    const dirs = await pluginDirs($, probe)
    if (typeof dirs === 'string') return dirs
    const r = await $.process.run(scriptArgv(`${$.plugin.root}/scripts/probe.py`, probe, dirs), { timeoutMs: PROBE_MS })
    return r.exitCode === 0 ? r.stdout : `the probe failed (exit ${r.exitCode}): ${r.stderr.trim() || r.stdout.trim()}`
  } catch (err) {
    return `the probe did not run: ${messageOf(err)}`
  }
}

/**
 * The person's probe runs in the background. Its report goes to the model as this plugin's message, not as the
 * person's words, because it quotes what another model said. A report whose conversation is gone starts no turn
 * in the one that took its place.
 */
function runInBackground($: EngineInterface, state: State, probe: Probe): void {
  const { conversation } = state
  $.clock.after(0, async () => {
    const report = await runProbe($, probe)
    if (state.conversation !== conversation) {
      $.ui.log(`the probe of ${probe.plugins.join(', ')} ended after its conversation; the report was not sent`)
      return
    }
    try {
      const res = await $.prompt.submit({ text: report })
      if (res.drop !== undefined) $.ui.log(`the report was dropped: ${res.drop}`)
    } catch (err) {
      $.ui.log(`the report was not sent: ${messageOf(err)}`)
    }
  })
}

export const register: Register = on => {
  const state: State = { conversation: 0 }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'probe-runner', description: 'Live check of plugins in a fresh tmux session: --model, plugins, steps joined by ;; (probe-runner)', argumentHint: '[--model <m>] <plugin,...> <step> [;; <step>]' })
    // Declared once at the start, so the tool list the prompt cache holds does not change mid-session.
    await $.tool.register({ name: TOOL_NAME, description: TOOL_DESCRIPTION, inputSchema: INPUT_SCHEMA })
    return r
  })

  on('classic.SessionStart', async (_, e, next) => {
    if (e.agent_id === undefined && e.source !== 'compact') state.conversation += 1
    return next(e)
  })

  // A plugin's tool waits behind ToolSearch by default; this one is listed, so the model can call it at once.
  on('tool.describe', { tool: /^mcp__probe-runner__probe$/ }, async (_, e, next) => ({ ...(await next(e)), isDeferred: false }))

  on('tool.call', { tool: /^mcp__probe-runner__probe$/ }, async ($, e) => {
    const probe = probeOf(e as Record<string, unknown>)
    if (typeof probe === 'string') return { deny: probe }
    return { result: await runProbe($, probe) }
  })

  // The engine prints the plugin name in front of command text, so the texts do not repeat it.
  on('command.run', { command: 'probe-runner' }, async ($, e) => {
    const probe = parseArgs(String(e.args ?? ''))
    if (typeof probe === 'string') return { text: probe }
    runInBackground($, state, probe)
    return { text: `started: ${probe.steps.length} step(s) with ${probe.plugins.join(', ')} on ${probe.model}; the report follows when it ends` }
  })
}
