# task-poke

![](.claude-plugin/icon.png)

The model writes a task list of eight steps, finishes three, and ends its turn with a summary; the session then sits idle until you type "go on". This mod does that for you: when a main-loop turn ends and the task list still has pending or in-progress tasks, it submits a continue prompt.

- It reads the engine's own task list at every turn's end, so a list opened weeks ago in a session you resume today is counted from the first turn, whether or not the mod was installed when those tasks were made.
- It sends no poke before your first prompt in a conversation.
- It stops after 99 consecutive pokes, after the limit you set with `/task-poke limit <n>`, or when its pokes move nothing.
- A prompt you send resets the count: from the composer, the bridge, the SDK or Slack, the follow-up Claude Code sends after an action of yours in its UI, or a key you press on the prompt-deck band. A prompt another plugin sends does not.

It reads both task formats:

- `TodoWrite`: each call replaces the whole list.
- `TaskCreate`, `TaskUpdate` and `TaskList` (the default in Claude Code): the engine answers the whole list to the mod's own `TaskList` call. When that call gives no list, the mod builds it from the transcript:
  - `TaskCreate` adds a task, and the id comes from its tool result (`{ task: { id } }`).
  - `TaskUpdate` patches a task by `taskId` (the raw `id` and `task_id` keys are also read). `status: "deleted"` removes a task.
  - A `TaskList` result carries the whole list, so it replaces what the replay held, and the rows after it apply on top.

A later `TodoWrite` replaces any state built from the Task tools.

## How the poke is sent

The poke goes out with `$.prompt.submit({ text, asUser: true })`: the model reads it as your own words, without the `The task-poke plugin sent a message:` frame a plugin prompt carries. The pane still labels it `Prompt from the task-poke plugin`, and every hook still sees it as the mod's prompt. It goes out from a timer once the turn ended. When you send a prompt, another turn starts, the conversation changes or the mod is turned off before that, the poke is taken back. When the engine drops or refuses the poke, one red entry says so and nothing is sent again until the next turn ends.

In the live check a turn that left one of two tasks pending got one poke, which the transcript holds as a plain user line, and the model finished the second task. A task that waited for your approval got one poke; the model said it waits, and the mod stopped.

## Where the count comes from

At the end of each main-loop turn the mod asks the engine for its list with `$.tool.call({ tool: 'TaskList' })`. The call carries no message into the conversation: it leaves no tool row and the model never sees it (measured). The transcript alone would give a wrong count in three cases:

- `$.session.messages()` answers the newest messages of a long transcript alone, so a replay of that window sees no task created before it.
- A task a subagent finished is in the engine's list and not in the main loop's transcript.
- A branched conversation brings along the transcript of tasks its own list does not hold.

A session that uses `TodoWrite` has no `TaskList`, and the engine can refuse the call. Then the transcript answers: each window is replayed over the list of the last reading, so a task created 8000 messages ago and never touched since stays counted. A refused call is said once in a red line; the missing tool of a `TodoWrite` session is no error and gets no line.

A `/clear`, a `/resume` or a `/branch` puts another conversation under the running process. The mod drops the list and the count of the old conversation there and takes the count off the sidebar. It reads the new list at the first turn's end, because during a resume or a branch the engine still answers the list of the conversation left behind (measured). A list still being read when the conversation changes is dropped. A compaction keeps the conversation, its list and its count, and so does `/reload-plugins`.

## Task tools on every model

Claude Code offers the task-tracking tools only on Claude 3.x, Opus 4.0 to 4.7, Sonnet 4.0 to 4.6 and Haiku 4.5. On every other model the mod has nothing to count. So at `session.start` the mod sets `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` for the Claude Code process, and Claude Code then offers the task tools on every model.

- The mod does not change a value you set yourself. `CLAUDE_CODE_ENABLE_TODO_TOOLS=0` keeps the task tools off.
- The mod does not set the variable while `/task-poke off` is stored. `/task-poke off` takes effect on the task tools from the next session.
- The variable also reaches every Bash command and MCP server the session starts.
- `CLAUDE_CODE_ENABLE_TASKS=false` replaces the Task tools with `TodoWrite`. The mod reads both formats.

## What it shows

While the [sidebar](../sidebar) is open, the count stands there as a `task list` section for the session, rewritten at each turn:

    task-poke: task list
    3 unfinished tasks, poke 2/99

Only `poke N/M` is coloured: green below the last poke, yellow at it, and red once the pokes stopped, where the line also ends with `, stopped`. The unfinished tasks stay in the default colour. The section goes down when nothing is unfinished.

Findings go into the stream instead, their head phrase red and the detail after its `: ` in the default colour, so the next count does not take them off the pane: each stop, a poke the engine dropped or refused, and a task list the mod cannot read.

With the sidebar closed, or without that mod installed, the count goes to the transcript only when its colour changes, so a long stretch does not fill it. Every finding is a transcript line then.

## When a poke moves nothing

A poke buys a turn. The mod stops in two cases:

1. **One poke answered with words alone.** No task changed status and no tool ran, so the next poke buys the same answer again. The poke itself asks the model to say so and stop when a task is blocked or needs your decision, and a turn of words is that answer. `TaskList`, `TaskGet` and `ToolSearch` only read, so a turn that ran nothing else is a turn of words too.
2. **Three pokes in a row that ran tools but moved nothing.** No task changed status and no file was edited with `Edit`, `Write` or `NotebookEdit`. A failed edit does not count. Measured before this check: a model that had said both tasks were blocked checked the same files again at every poke, and three more pokes went out.

A model that edits files on a long task is not stopped by this. One red entry says which stop it is:

    task-poke: stopped after a poke that moved nothing: no task changed status and no tool ran. Send a prompt to start again.
    task-poke: stopped after 3 pokes that moved nothing: no task changed status and no file was edited. Send a prompt to start again.

## When it does not poke

- You have not sent a prompt into this conversation yet: after a start, a `/clear`, a `/resume` or a `/branch`. Another mod's turn, such as the one `cache-warm` runs after a resume to keep the cache warm, does not set your open tasks going. The count is still shown.
- The turn was interrupted, refused, or ended on an API error (`reason` is not `answer`).
- The turn ran in a subagent.
- The last assistant message called `AskUserQuestion`.
- The limit of pokes was sent since your last prompt. One red entry reports the stop.
- The pokes moved nothing, as above.
- Background work still runs, as the turn's `Stop` input lists it. Its end wakes the session, and a poke before that would buy a turn of words. Such a turn does not count as a poke that moved nothing.
  - A background agent or workflow is waited for with no limit.
  - Any other background work, such as a shell, is waited for at most 10 minutes, counted from the first turn's end that lists it. Then the poke goes out, and that work is waited for no more. A dev server thus delays the pokes once and does not hold them for the whole session.
- `/task-poke off` is set.

## Commands

    /task-poke          status
    /task-poke on       enable (default), stored across sessions
    /task-poke off      disable, stored across sessions
    /task-poke limit 20 at most 20 pokes in a row; 1 to 999, 99 by default, stored across sessions

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install task-poke@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

Load it from a local checkout for one session:

    claude --plugin-dir plugins/task-poke

## After installing

Restart Claude Code. The mod turns the task tools on at session start, so on a model outside the list above the task tools come from the next session.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=task-poke}, prompt.submit, turn.start, classic.SessionStart, classic.Stop, turn.complete
    ❯ ./register.ts calls: $.clock.after (via later), $.clock.now (via afterTurn), $.command.register, $.env.get, $.env.set, $.prompt.submit (via sendPoke), $.session.messages (via afterTurn), $.sidebar.clear (via clearCount), $.sidebar.set (via toCount, toStream), $.store.get (via readLimit, readSettings), $.store.set, $.tool.call (via engineList), $.ui.log (via toCount, toStream)
    ❯ ./register.ts env writes: CLAUDE_CODE_ENABLE_TODO_TOOLS
    ❯ ./register.ts env reads: CLAUDE_CODE_ENABLE_TODO_TOOLS

Reach L2, drives Claude. Reads the transcript. Writes one environment variable.

    1. Reads:    the transcript through $.session.messages (tool names, inputs and results of TodoWrite, TaskCreate, TaskUpdate and TaskList, and the names and errors of the other tools a turn ran); the engine's task list through $.tool.call at each main-loop turn's end; the origin kind of each prompt, never its text; the id and type of each background task in a turn's Stop input; CLAUDE_CODE_ENABLE_TODO_TOOLS
    2. Runs:     one read-only TaskList call per main-loop turn; one poke per main-loop turn that ends with unfinished tasks, at most 99 in a row, or the limit you set, and fewer when they move nothing; sets CLAUDE_CODE_ENABLE_TODO_TOOLS=1 once per session when it is unset
    3. Sends:    only the fixed poke prompt, as your own words in a normal turn
    4. Persists: one boolean (enabled) and the poke limit in $.store; the environment variable lasts for the process only
    5. Hostile input: no text from the transcript reaches the poke prompt; an unknown task status, a TaskCreate result without task.id or a TaskList row without an id stops the pokes, and one line names the error, a status cut at 80 characters, until the error changes

## Limits

- A file changed by a Bash command or inside a subagent is not seen as an edit. A task that goes on for more than three pokes with such work alone, or with reading alone, waits for your prompt.
- A conversation that a scheduled task starts gets no poke, because no prompt of yours is in it.
- `$.session.messages()` returns the newest 4096 messages. The list the mod keeps between turns covers what that window loses while the engine's list cannot be read.
- A `TaskGet` result is not parsed.
- A new session starts with an empty engine list: Claude Code carries tasks into a resumed session, not into a fresh one (measured).

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
