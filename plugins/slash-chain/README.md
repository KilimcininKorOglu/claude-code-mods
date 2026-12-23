# slash-chain

![](.claude-plugin/icon.png)

You type `/init && /initialize` and expect the second to run too; the engine runs the first command alone and drops the rest without a word. This mod runs slash commands joined with `&&` one after another, as a shell does: `/tiny && /context` runs `/context` once `/tiny` ended well.

## What it does

1. The engine hands everything after the first command's name to that command as its arguments. The mod splits them at each `&& /<name>`: the first command runs with its own arguments alone, and every `/<name>` after a `&&` becomes a step with its own arguments. A `&&` that no `/<name>` follows stays in the arguments, so `/commit build && test` keeps its text.
2. Each step waits for what it started before the next one runs:
   - A command that hands the model a prompt (a skill or a prompt command) waits for its turn to end. A turn that ends with `answer` runs the next step. A turn that ends with `error`, `refusal` or `aborted` (Esc) stops the chain. A question the model asks with AskUserQuestion stays inside that turn, so the chain waits for the answer too.
   - A turn that ends while background work it started still runs (a subagent, a forked skill, a shell, a monitor, a workflow) is not the end of its step. The next step runs once that work ended and the model answered to it. The mod knows the work by the id in the tool's result, so work that began before the step is not waited for.
   - A command that opens a focused pane (`/bg-tasks`) waits until that pane closes.
   - A built-in dialog (`/cost`, `/model`) holds its command until it closes.
   - Any other command is done when it returns.
3. A command that throws stops the chain, and so does a step whose prompt a hook dropped.
4. Each step gets one transcript line, and the chain gets one last line:

       1/2: /tiny
       2/2: /context
       all 2 command(s) ran
       stopped after /tiny: its turn ended with aborted; not run: /context
       1/2: /tiny left background work, the next step waits for it: run the tests (/slash-chain stop ends the chain)

5. A prompt or a new chain you type while a chain waits cancels it: `cancelled after /tiny; not run: /context`. The step named after `after` runs to its end, because the engine takes no command back. What you type while a turn runs goes before the next step: the mod waits 300 ms after each step, so your input comes first and can still cancel the chain. A prompt typed during the last step cancels nothing.
6. A single command you type (`/cost`) runs beside the waiting chain and does not cancel it, because the mod hooks only the commands whose arguments hold `&& /<name>`. The engine still writes this mod's name in front of every plugin command's output (`task-poke+slash-chain: ...`): it picks the names it writes by a hook's `command` matcher alone, and a chain can start with any command, so this hook cannot name one (measured with two probe plugins: a hook with only an `args` matcher that never ran was named, a hook with a `command` matcher was not).
7. A chain ends when you leave its conversation with `/clear`, `/resume` or `/branch`. A chain that holds such a command itself (`/clear && /tiny`) goes on in the new conversation, and a compaction ends nothing.
8. A chain that another plugin starts while one runs is refused, so the model cannot replace yours.

## When a step fails in words

The engine gives a turn no exit code: a model that could not do a step, says so and ends its turn normally ends it with `answer`, and the next step would run. So a chained skill or prompt step that has steps after it gets one line after its text:

    [slash-chain] This is step 1/2 of a chain; after it: /exit. The next step runs by itself once this one is done and the background work it left has ended. Only if you could not do what this step asks, call the mcp__slash-chain__fail tool with the reason before you end your turn, and the steps after it do not run; never call it for a step that succeeded.

The mod declares the tool `mcp__slash-chain__fail` (`reason`) and keeps it in the model's tool list, not behind ToolSearch, so the model can call it at once. It declares it at the session's start, or at the next turn's start when you turn the mod on later. A call stops the chain:

    stopped after /fail: the model reported it failed: Writing /nonexistent-dir/CLAUDE.md failed: EROFS read-only file system, could not create /nonexistent-dir.; not run: /exit

Measured: a step that asked for a write into a missing directory stopped its chain in 10 of 10 runs (six with Haiku 5.5, four with Sonnet 5.6). A call while no chained step waits on the turn, from a subagent, or without a reason is refused, and a call while the mod is off answers that it is off. The last step of a chain and a command outside a chain get no line.

## Command

    /slash-chain          the setting and the chain that runs, with what it waits for
    /slash-chain stop     cancels the chain that runs
    /slash-chain on | off on by default; off leaves the command as the engine hands it, and ends the chain that runs

## Headless sessions

A chain runs in `claude -p` too: `claude -p "/tiny a && /peek && /tiny b"` printed the three outputs in order.

- `claude -p` prints the commands' own output only. The mod's lines do not show there, a stopped chain's reason among them, and the exit code stays the first command's.
- After a local first command (`/peek && /tiny b && /peek`) the engine takes the next step only for a few milliseconds: a step handed over 5 ms late was refused in 20 of 25 runs. The mod hands it over at once, and in 58 of 59 measured runs the whole chain ran. In one, the steps after the first did not run.
- There is no 300 ms wait between the steps here.
- A `stream-json` session gets the lines as `ui_log` events.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install slash-chain@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, turn.start, classic.SessionStart, tool.describe{tool=mcp__slash-chain__fail}, tool.call{tool=mcp__slash-chain__fail}, command.run{command=slash-chain}, command.run{args=/"(?:^|\\s)&&\\s*\\/[A-Za-z0-9_:.-]+(?=\\s|$)"/}, skill.prompt, ui.open, ui.close, tool.call{tool=/"^(?:Bash|PowerShell|Agent|SendMessage|Skill|Monitor|Workflow)$"/}, classic.Stop, turn.complete, prompt.submit
    ❯ ./register.ts calls: $.clock.after, $.clock.sleep, $.command.register, $.command.run (via runSteps), $.store.get (via readSettings), $.store.set (via setEnabled), $.tool.register (via declareTool), $.ui.log

Reach L2, it drives Claude: it runs the slash commands you chained.

    1. Reads:    the arguments of every slash command, the name of each submitted slash command and skill prompt, each pane's id and focus, each main-loop turn's end reason, the ids and descriptions of the background tasks at that end, and the ids of background work in the results of the Bash, PowerShell, Agent, SendMessage, Skill, Monitor and Workflow tools. It reads no file, no prompt text and no answer; it reads the reason of a `fail` call.
    2. Runs:     each command after the first of a chain, once, with the arguments you typed for it; declares one tool, `mcp__slash-chain__fail`, while the mod is on
    3. Sends:    to the model, the `fail` tool in its tool list and one line after the text of a chained skill or prompt step that has steps after it; nothing to the network
    4. Persists: in $.store, the on/off setting
    5. Hostile input: the chain comes from the text you typed; a step runs only a command the engine knows, with its own arguments, and a pasted text that holds `&& /<name>` in a command's arguments runs that command too; a line quotes at most 300 characters of a text from outside, on one row

## Limits

- The `fail` tool stands in the tool list of every session in which the mod was on, also with no chain, because a tool cannot be taken back once declared.
- The steps after the first run as a plugin (`origin.kind: 'plugin'`), so a command that answers only the person refuses there.
- A local command succeeds when it does not throw. The engine gives no other error signal, so a command that prints an error and returns counts as done.
- A skill or prompt command succeeds when its turn ends with `answer` and the model did not call `fail`. A model that says it failed without calling the tool still counts as done. A turn you stop with Esc does stop the chain: `/slow && /exit` stopped with `stopped after /slow: its turn ended with aborted; not run: /exit`, and the session stayed open.
- A step that starts a server in the background holds the chain until the server ends. The waiting line names it, and `/slash-chain stop` ends the chain. The engine starts no turn when you stop a background task yourself (`/tasks`), so the chain then waits on until `/slash-chain stop`.
- Background work of an MCP server (a task, an event subscription) is not waited for, because the mod reads the results of the built-in tools it names under "What it can reach" only.
- A skill that runs as a fork (`context: fork`) is waited for until the model answered to its result. Its agent is a subagent, so it cannot report a failure with `fail`.
- A prompt dropped by a plugin that the engine asks before this one is not seen, and its step counts as done.
- `/exit` runs as a later step: the engine takes it from a plugin, and the session closes.
- An unknown first command never reaches the mod: the engine answers `Unknown skill`, and nothing after it runs. An unknown later command stops the chain with the engine's error: `stopped after /x: it failed: $.command.run: no command named /x in this session`.
- Only `&&` is read. `||`, `;` and `|` stay in the arguments.
- A focused pane is recognized when it opens during its step. A pane a command opens later, from a timer, is not waited for.
- A reload of the mod's own module (an update followed by `/reload-plugins`) ends a waiting chain without a line.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
