/** The value bg-tasks keeps in the session (`$.state`): the background shell tasks it lists. */

/**
 * Who moved a command to the background: the person with Ctrl+B, the model with `run_in_background`, or
 * the engine on its own (a timeout, a turn abort, a message that had to reach the model).
 */
export type Who = 'you' | 'model' | 'auto'

/**
 * One background shell: its task id, what it runs, when it started and who backgrounded it; the id of
 * the Bash call that started it, which the engine's notification names; for a subagent's, the agent's
 * id, and whether the engine ends it with the agent's final answer.
 */
export type Task = { id: string; label: string; startedAt: number; by: Who; toolUseId?: string; agentId?: string; endsWithAgent?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'bg-tasks': { tasks: Task[] }
  }
}
