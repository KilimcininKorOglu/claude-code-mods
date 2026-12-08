# task-poke

The model writes a task list of eight steps, finishes three, and ends its turn with a summary; the session then sits idle until you type "go on". This mod does that for you: when a main-loop turn ends and the task list still has pending or in-progress tasks, it submits a continue prompt. It reads the engine's own task list at the session's start, so a list opened weeks ago in a session you resume today is counted from the first turn, whether or not the mod was installed when those tasks were made. It stops after 99 consecutive pokes, after the limit you set with `/task-poke limit <n>`, or after a poke that moved nothing. A prompt you send resets the count: from the composer, the bridge, the SDK or Slack, the follow-up Claude Code sends after an action of yours in its UI, or a key you press on the prompt-deck band. A prompt another plugin sends does not.

It reads both task formats:

- `TodoWrite`: each call replaces the whole list.
- `TaskCreate`, `TaskUpdate` and `TaskList` (the default in Claude Code): `TaskCreate` adds a task, and the id comes from its tool result (`{ task: { id } }`). `TaskUpdate` patches a task by `taskId` (the raw `id` and `task_id` keys are also read). `status: "deleted"` removes a task. A `TaskList` result carries the whole list, so it replaces what the replay held, and the rows after it apply on top.

A later `TodoWrite` replaces any state built from the Task tools.

## How the poke is sent

The poke runs the mod's own markdown command `/task-poke:send <prompt>`, whose body is its arguments alone. The transcript shows that command line, and the model reads the poke as it is written, as it reads a typed slash command. A `$.prompt.submit` text would reach it inside a `The task-poke plugin sent a message:` frame. The command runs from a timer once the turn ended, because the engine refuses `$.command.run` inside the `turn.complete` hook the turn waits on. When the engine refuses the command, one red entry says so and the poke goes out as a plugin prompt, with that frame.

In the live check a turn that left one of two tasks pending got three pokes as `/task-poke:send The task list still has unfinished tasks. ...`, the model answered each with words, and the mod stopped after the third.

## The count and the transcript window

`$.session.messages()` answers the newest messages of a long transcript alone, so a replay of that window sees no task created before it. The mod closes that gap from two sides:

1. At the session's start it reads the engine's own list once, with `$.tool.call({ tool: 'TaskList' })`. A resumed session brings back tasks whose `TaskCreate` sits far outside the window, and this reading counts them from the first turn. The call carries no message into the conversation: it leaves no tool row and the model never sees it (measured). When it fails, because the task tools are off or the engine refused it, one red line says so and the transcript answers alone.
2. Each later window is replayed over the list of the last reading, so a task created 8000 messages ago and never touched since stays counted.

A `/clear` or a `/resume` puts another conversation under the running process. Only the classic `SessionStart` event names it, so the mod drops the list and the count of the old conversation there, takes the count off the sidebar and reads the engine's list of the new one. Measured before this check: a `/clear` left the old list in place, and an empty new conversation got pokes for tasks it never had. A compaction keeps the conversation, its list and its count.

A `TaskList` the model itself calls is read the same way: its result is the whole list, and it replaces what the replay held.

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

Only `poke N/M` is coloured: green below the last poke, yellow at it, and red once the pokes stopped; the unfinished tasks stay in the default colour. The section goes down when nothing is unfinished. Findings go into the stream instead, their head phrase red and the detail after its `: ` in the default colour, so the next count does not take them off the pane: the stop at the limit of pokes, the stop after a poke that moved nothing, a poke the engine dropped, and a task list the mod cannot read.

With the sidebar closed, or without that mod installed, only a turn that sent a poke writes its line to the transcript, and the three findings are transcript lines, as before.

## When a poke moves nothing

A poke buys a turn. When that turn changed no task's status and ran no tool, the poke moved nothing: the model answered with words and the next poke buys the same answer again. After one such poke the mod stops and one red entry says so:

    task-poke: stopped after a poke that moved nothing: no task changed status and no tool ran. Send a prompt to start again.

The poke itself asks the model to say so and stop when a task is blocked or needs your decision, so a turn of words after a poke is that answer. Measured with the earlier limit of three: a task that waited for the person's approval got three pokes and three replies that it waits.

Only the task tools that read do not count as work: a turn that ran `TaskList`, `TaskGet` or `ToolSearch` and nothing else moved nothing. Any other tool counts, so a model working through a long task is never stopped by this. Your next prompt starts the pokes again.

## When it does not poke

- The turn was interrupted, refused, or ended on an API error (`reason` is not `answer`).
- The turn ran in a subagent.
- The last assistant message called `AskUserQuestion`.
- The limit of pokes was sent since your last prompt. One red entry reports the stop.
- The last poke moved nothing, as above.
- Background work still runs: the turn's `Stop` input lists a background task or agent. The model only waits for it, so a poke would buy a turn of words. Such a turn sends no poke and does not count as a poke that moved nothing. The first turn that ends with no background work pokes again. Measured before this check: a session that waited for two background agents got three continue prompts in a row and answered each with one sentence.
- `/task-poke off` is set.

## Commands

    /task-poke          status
    /task-poke on       enable (default), stored across sessions
    /task-poke off      disable, stored across sessions
    /task-poke limit 20 at most 20 pokes in a row; 1 to 999, 99 by default, stored across sessions
    /task-poke:send <prompt>  the command a poke runs; typed, it sends the prompt as written

`/task-poke:send` is the mod's second command, the one exception to one command per mod, because only a markdown command hands the model a prompt without the plugin frame.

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

    ❯ ./register.ts hooks: session.start, command.run{command=task-poke}, prompt.submit, classic.Stop, turn.complete
    ❯ ./register.ts calls: $.clock.after (via sendPoke), $.command.register, $.command.run (via sendPoke), $.env.get, $.env.set, $.prompt.submit (via submitPoke), $.session.messages (via afterTurn), $.sidebar.clear (via clearCount), $.sidebar.set (via toCount, toStream), $.store.get (via readLimit, readSettings), $.store.set, $.tool.call (via seedTasks), $.ui.log (via toCount, toStream)
    ❯ ./register.ts env writes: CLAUDE_CODE_ENABLE_TODO_TOOLS
    ❯ ./register.ts env reads: CLAUDE_CODE_ENABLE_TODO_TOOLS

Reach L2, drives Claude. Reads the transcript. Writes one environment variable.

    1. Reads:    the transcript through $.session.messages (tool names, inputs and results of TodoWrite, TaskCreate, TaskUpdate, TaskList and AskUserQuestion); the engine's task list through one $.tool.call at the session's start; the origin kind of each prompt, never its text; the number of background tasks in each turn's Stop input; CLAUDE_CODE_ENABLE_TODO_TOOLS
    2. Runs:     one read-only TaskList call at the session's start and at /task-poke on; one /task-poke:send run per main-loop turn that ends with unfinished tasks, at most 99 in a row, or the limit you set, and none after one that moved nothing; sets CLAUDE_CODE_ENABLE_TODO_TOOLS=1 once per session when it is unset
    3. Sends:    only the fixed poke prompt, as a normal turn
    4. Persists: one boolean (enabled) and the poke limit in $.store; the environment variable lasts for the process only
    5. Hostile input: no text from the transcript reaches the poke prompt; an unknown task status, a TaskCreate result without task.id or a TaskList row without an id stops the pokes, and one line names the error until the error changes

## Limits

- `$.session.messages()` returns the newest 4096 messages. The reading at the session's start and the list the mod keeps between turns cover what that window loses.
- A `TaskGet` result is not parsed. `TodoWrite`, `TaskCreate`, `TaskUpdate` and `TaskList` build the state.
- The list the mod keeps lives in the session's plugin state. A `/reload-plugins` runs `session.start` again, so the engine's list is read again with it.
- A new session starts with an empty engine list: Claude Code carries tasks into a resumed session, not into a fresh one (measured).

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
