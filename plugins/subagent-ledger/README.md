# subagent-ledger

![](.claude-plugin/icon.png)

You fan a task out to five subagents, and afterwards `/cost` gives one total: which agent read the whole repository, and which one ran for four minutes, stays hidden. This mod shows what each subagent of the session spent: its turns, its wall-clock time and its tokens, one row per agent, the costliest first.

## What it does

1. The mod hooks `agent.spawn`, which names what the subagent is: its agent type (`Explore`, `general-purpose`, a plugin's agent, `fork`) and the one-line description of its task. It keeps that against the agent id the spawn answers with, together with the model the spawn resolved, and draws the row as running at once.
2. It hooks `turn.complete` of every subagent loop. That turn is the subagent's answer, so it ends the run: `done` when the turn ended with an answer, `stopped` when it was interrupted, refused or ended on an API error. Each of those turns adds one turn, its `durationMs`, and its tokens: the input, the output, the cache reads and the cache writes the engine reports for that turn. The turn also names the model that answered it, which replaces the spawn's model, drawn without the vendor prefix and without the date of a full id, so `claude-haiku-4-5-20251001` reads as `haiku-4-5`. A main-loop turn is not counted.
3. It hooks `turn.step`, one model request, to draw a subagent as running again when its loop runs after it answered, as it does when SendMessage resumes it. A main-loop step is not read.
4. While the [sidebar](../sidebar) is open, the ledger is one `subagents` section that stays for the session and is rewritten at each spawn, at each subagent turn and when a subagent runs again:

       subagents
       port the config loader to the new schem… · opus-5 · 7 turn · 4m 10s · T 260k · I 5k · O 9k · CR 210k · CW 36k · running
       find the parser · haiku-4-5 · 3 turn · 42s · T 81k · I 2k · O 1k · CR 70k · CW 8k · done
       read the tests · haiku-4-5 · 1 turn · 9s · T 30k · I 1k · O 500 · CR 24k · CW 5k · stopped
       2 more · 150k

   A row's name is the description of its task, cut at 40 characters; a spawn that named no description shows its agent type there instead. Its tokens read as `T` the total, `I` the input the cache did not serve, `O` the output, `CR` the cache reads and `CW` the cache writes; the last four add up to `T`. A row ends with its status word: `running` yellow while its subagent runs, `done` green once it answered, and `stopped` faint when its run ended without an answer. The model is coloured by family (opus red, fable yellow, sonnet green, haiku faint). The `T` total is yellow from 80% of the limit (200k tokens by default) and red once the subagent reached it, in every status. The label, the turns, the time and the tokens by kind stay in the default colour. The rows past the third are one faint line with their tokens added up, so a fan-out of twenty agents still holds four rows.
5. With the sidebar closed, or without that mod installed, the transcript gets a line instead, only when a subagent starts, answers, stops, resumes or passes the limit. The line carries the totals, how many subagents run, stopped or passed the limit, and the clock time; turns and tokens that only grow write nothing:

       subagent-ledger: 3 subagent · 2 turn · 41s · 310k · 1 running · 1 over 200k · 14:05

6. `/subagent-ledger` prints the totals and every subagent of the session, the costliest first, whatever the sidebar shows.

## Command

    /subagent-ledger             on or off, the limit, the totals and every subagent
    /subagent-ledger on | off    on by default
    /subagent-ledger limit 500   a subagent over 500k tokens is drawn red; 1 to 10000, 200 by default, stored across sessions

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install subagent-ledger@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Install the [sidebar](../sidebar) mod for the per-agent rows. Without it the mod writes the totals to the transcript when a subagent's state changes.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, command.run{command=subagent-ledger}, agent.spawn, turn.step, turn.complete
    ❯ ./register.ts calls: $.clock.now (via show), $.command.register, $.session.id, $.sidebar.clear (via clearShown), $.sidebar.set (via show), $.store.get (via readLimit, readSettings), $.store.set (via setEnabled, setLimit), $.ui.log (via show)

Reach L0, draws and remembers.

    1. Reads:    each spawn's agent type, description and resolved model, each subagent turn's id, duration, end reason, model and token counts, and the agent id of each model request. It reads no prompt, no answer, no file and no tool result.
    2. Runs:     nothing
    3. Sends:    nothing to the model; the rows and the transcript lines are for the person only
    4. Persists: in $.store, the on/off setting and the limit; the ledger itself lives in memory and ends with the conversation
    5. Hostile input: the only text drawn is the agent type, the spawn's own description, cut to 40 characters, and the model id the engine reports; a control character in any of them is collapsed to a space, so a newline forges no row in the command answer

## Limits

- The ledger counts turns as they end. A subagent still running is in the rows, yellow, with what it has spent so far.
- A run ends in the ledger only at the subagent's `turn.complete`. A subagent whose run ends without one stays yellow. Whether every kind of end (a `TaskStop`, a killed background agent) raises that event is not measured.
- A subagent whose spawn this mod did not see (one started before it loaded) is counted under the label `agent`, because only the spawn names the type. Its model is empty until one of its turns names one, and a row without a model draws without that field.
- The tokens are the engine's own per-turn counts. A turn that got no response carries none and adds zero.
- Tokens are not dollars. What a cache read costs against a subscription's limits is not documented.
- The ledger is per conversation. A restart, `/clear`, a resume and a fork start it empty; a compaction keeps it. A late turn of a subagent from a conversation you left is not counted. After a resume back into that conversation, its own subagents are counted again, from zero; one that was still running then has the label `agent`. A finished subagent you continue with a message is counted in the conversation that continues it, also in a fork. The counts are not written to disk.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
