# bg-tasks

![](.claude-plugin/icon.png)

The model starts a dev server or a file watcher in the background, moves on, and forgets about it. An hour later it is still running and you have no idea where it came from. This mod keeps every background shell task of the session in sight until it ends, and lets you stop any of them with one press.

## What it does

1. It watches the Bash tool. Any call that returns a `backgroundTaskId` goes on the list: one the model started with `run_in_background`, one you sent to the background with Ctrl+B, or one the engine moved there on its own (at the command's timeout, at a turn abort, so that a queued message could reach the model, or because the background job it waited for ended). The `who` column says which: `model`, `you` or `auto`.
2. A task leaves the list when:
   - its notification arrives (`<task-notification>` with a `<task-id>` and a status other than `running`). The main loop reads it as a prompt. A subagent that is still running reads it as a queued message inside its own loop. A subagent that had already answered is resumed with it, and the mod then reads that agent's messages at the end of its turn. On these two subagent paths the block must also carry the `<tool-use-id>` of the Bash call that started the task, because a person or another session can queue a message there too;
   - a subagent that ran in the foreground answers. The engine ends that agent's background tasks along with its answer and sends no notification, so the mod closes them as `killed`;
   - the model stops it with the TaskStop tool;
   - you stop it in the pane or on the sidebar's button. A task that runs no longer when you press leaves the list too, and the answer says `already ended: npm run dev`. This is the way out for a task you stopped in Claude Code's own task view, because the engine sends that notification only with the next turn.
3. Without the sidebar, the transcript gets one line each time the list changes: a task starts or ends, another task becomes the oldest, or the oldest one passes an hour. The line names how many run, when the oldest one started and its command. A clock time is used, never an age, because the line stays in the transcript:

       bg-tasks: 2 running · oldest started 14:05 (npm run dev)
       bg-tasks: 2 running · oldest started 14:05, running over an hour (npm run dev)

   When the last task ends, the line says `no background shell task is running`. An age that only grows writes no line. After `/clear`, or a resume or a fork in the same window, the new transcript gets the line again after one second while a listed task runs. Every 30 seconds an open pane and sidebar section are redrawn with the new ages.
4. `/bg-tasks` opens a pane with one row per task, oldest first:

          age  who    command
       [ stop ]    12m  model  npm run dev
       [ stop ]     3m  you    tail -f logs/app.log

   Enter on a row stops that task through the engine's TaskStop tool, with your press as the consent. The pane then says `stopped: npm run dev`, or `not stopped: ...` with the reason, in which case the task stays listed. Where no attached screen draws panes (a `-p` run, for one), the engine places none, and `/bg-tasks` says so with the engine's reason; `/bg-tasks list` and `/bg-tasks stop <id>` do the same work without it.
5. With the [sidebar](../sidebar) open, the list goes there instead and the transcript gets no line. It is one section titled with the count (`2 running`), holding the same rows, each with its own `[ stop ]` button in front of it. In a row the age and who started it are faint and the command is in the default colour; an age of an hour or more turns yellow, so a runaway task stands out. A button runs `/bg-tasks stop <id>`, which stops the task the same way. A sidebar from before the line button draws the rows without a button; the pane and `/bg-tasks stop <id>` keep working there. Without the sidebar, everything works as above.
6. A task that ends by itself also leaves one entry in the sidebar's stream. That way the pane keeps a record of what ended, while the section above holds only what still runs. The entry says how the task ended, and only that word is coloured: `finished` green for `completed`, `killed` yellow, `failed` (or any other status the engine reports) red:

       bg-tasks: task finished
       sleep 600 · finished after 12m

       bg-tasks: task failed
       npm test · failed after 3m

   A task you or the model stopped writes no such entry; the pane already says `stopped: <task>`. With the sidebar closed the same text is one transcript line (`npm test · failed after 3m`), in front of the line of step 3.

In the live check all three subagent paths closed their task: a foreground subagent's `sleep 5` that it waited out, a foreground subagent's `sleep 120` that it left running when it answered, and a background subagent's `sleep 15` that ended after the agent did.

In an earlier live check the model started `sleep 900` in the background. The mod listed it with its age. A press on its row in the pane stopped the process, and the list and the engine's `1 shell` footer went away.

## Command

    /bg-tasks            opens or closes the pane
    /bg-tasks list       the tasks as text, with their ids
    /bg-tasks stop <id>  stops that task; this is what a sidebar button runs
    /bg-tasks on | off   on by default; off clears the list

The command is not `/bg`, because the engine keeps `/bg` for its built-in `/background`.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install bg-tasks@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.tsx hooks: session.start, command.run{command=bg-tasks}, classic.SessionStart, tool.call{tool=Bash}, tool.call{tool=TaskStop}, prompt.submit{origin has {kind=task-notification}}, prompt.attachment{type=queued_command}, turn.complete, ui.render{component=Pane} (default matcher key: plugin)
    ❯ ./register.tsx answers its own command: command.run{command=bg-tasks}
    ❯ ./register.tsx gating hook without .catch: classic.SessionStart
    ❯ ./register.tsx gating hook with .catch: tool.call{tool=Bash}
    ❯ ./register.tsx gating hook with .catch: tool.call{tool=TaskStop}
    ❯ ./register.tsx gating hook with .catch: prompt.submit{origin has {kind=task-notification}}
    ❯ ./register.tsx calls: $.clock.after, $.clock.every, $.clock.now, $.command.register, $.session.messages (via afterAgentTurn), $.sidebar.clear (via offSidebar), $.sidebar.set (via toSidebar, toStream), $.state.get (via restore), $.state.set (via changed), $.store.get (via readSettings), $.store.set (via setEnabled), $.tool.call (via stopTask), $.ui.close (via togglePane), $.ui.invalidate (via draw), $.ui.log (via logChange, toStream), $.ui.open (via togglePane), $.ui.panes (via togglePane), $.ui.resolve
    ❯ ./register.tsx state writes: bg-tasks.tasks
    ❯ ./register.tsx state reads: bg-tasks.tasks

Reach L2: it calls a tool.

    1. Reads:    the command and the result of each Bash call; the text of task notifications; the task id of each TaskStop call; at the end of a subagent's turn, the messages of a subagent that started a listed task
    2. Runs:     the engine's TaskStop tool, only on your press in the pane or on the sidebar's button
    3. Sends:    nothing to the model; the transcript line, the sidebar section and the pane are for you only
    4. Persists: in $.store, the on/off setting; the task list lives in memory and in $.state, which Claude Code holds until it exits and other plugins can read but not write
    5. Hostile input: a task id reaches TaskStop only from the list the engine's own Bash results built; a queued message or a subagent's message closes a task only when its <task-notification> block names the id of the Bash call that started the task, which the engine's own notification carries (2111 of 2111 measured) and typed text does not know; that id is in the session's transcript file, so a writer who reads the file can still take a task off the list, though its process keeps running

## Limits

- Only tasks started while the mod is loaded and on are listed; one started before the install or while the mod was off is unknown to it. The list outlives a `/reload-plugins` and an update of the mod in an open session.
- Only background shells are listed; subagents, workflows and monitors are not.
- A task that ends while its notification is still queued (the session was busy) stays listed until the notification arrives.
- When a step of the mod's own fails, for example when the clock cannot be read, the session start, the Bash call, the TaskStop call and the task notification go on as they would without the mod, and an ended task still leaves the list. A task started while its step fails is not listed. One line names the failed step: a yellow entry in the sidebar while it is open, else in the transcript. Each step writes its line once until that step fails another way, so two steps that fail in turn write one line each. A failed redraw on the 30-second tick writes the same kind of line, and the next tick redraws again. A failed redraw after a stop in the pane leaves the pane as it was, so each press writes a line with the stop's result. When the call or the notification itself fails, its error reaches you as it came, with no line from the mod.
- When the clock cannot be read while the pane is drawn, the pane shows its rows with `?` as the age, and a press on a row still stops that task. One line says that the pane step failed.
- When `/bg-tasks stop <id>` (the sidebar button), `on` or `off` did its work and the redraw after it fails, the work stays done, and the command answers with its result and the failed step, for example `stopped: sleep 600; the redraw step failed, ...`. When the store refuses an `on` or an `off`, the command fails and the setting stays as it was.
- When the messages of a subagent cannot be read at the end of its turn, a task whose notification is in those messages stays listed. A task that the subagent's final answer ended still leaves the list. One line per subagent says so, with the engine's reason.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
