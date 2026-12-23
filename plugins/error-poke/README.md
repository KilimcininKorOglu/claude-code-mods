# error-poke

![](.claude-plugin/icon.png)

You leave the model working, and when you come back the session sits idle with `API Error: Connection lost mid-response` and the work half done. The engine gave up after its retries and nobody told the model to go on. This mod does: when an API error kills a turn, it sends one continue prompt so the model carries on, at most 99 times in a row, or as many as you set with `/error-poke limit <n>`.

## What it does

1. It watches `turn.complete` of the main loop. A subagent's turn is left alone.
2. It acts on one kind of end only: `reason: "error"`, a turn the engine reports as dead on an API error, its own retries used up. A turn you interrupted is `aborted` and a model refusal is `refusal`; neither gets a prompt. An error another try does not fix gets one line and no prompt: a request the API refuses (the context limit is one), a model you cannot use, a billing or account problem.

       error-poke: the turn died on an API error another try does not fix (invalid request), so no continue prompt goes out. Send a prompt once it is fixed.

   A lost login is tried again, because it often comes back by itself, and after a `/login` the work goes on.
3. It sends this prompt, which runs once the session is idle:

       The previous turn was cut off by an API error, not by me. Continue where you stopped; do not start over. If you cannot tell how far you got, say so and stop.

   The interrupted turn's work is still in the transcript, so the prompt asks the model to carry on rather than repeat it.
4. The prompt waits before it goes out, longer after each failure in a row: 5 s, 15 s, 45 s, 135 s, then 5 minutes each. An overloaded API usually recovers in seconds, and one that is down for hours does not burn the whole limit back to back. These cancel the waiting prompt: a prompt of yours, also one you queued while the turn that died was still running; a turn you interrupt; `/error-poke off`; and another conversation (`/clear`, `/resume`, `/branch`).

   A turn that a usage limit stopped waits for the limit instead, because every prompt before the reset would fail the same way. The one continue prompt goes out five minutes after the reset of the session or weekly limit Claude Code's own `You've hit your ... limit` text names. When the text names neither, it waits for the limit that reads 100% or more (the latest reset, when several are full):

       error-poke: the turn hit the 5h usage limit, continuing at 14:05 (in 2 h 5 min) (1/99)

   Claude Code can continue by itself after a reset less than a day away (its `autoContinueAtUsageLimit` setting). It does so within about two minutes of the reset, and that cancels this mod's prompt, so the work is continued once. The mod covers the rest: a later reset or the setting turned off, once you have answered the question Claude Code asks then (see [Limits](#limits)), and a wait of Claude Code's that you ended. Esc on Claude Code's wait does not cancel the mod's; `/error-poke off` does.

   A usage limit counts only when it is what stopped the turn. A lost connection while a limit is full, as with usage credits, takes the usual wait.

   A limit of another provider behind a gateway is not known to the session. When the error text says `Usage limit reached for 5 hour` (any number of hours), the mod tries again every 30 minutes, so the work goes on at most half an hour after that limit opens.

   Every prompt also writes one line to the transcript, so you know why the session will move by itself:

       error-poke: the turn died on an API error, continuing in 5 s (1/99)

5. At most 99 prompts go out for one stretch of failures, or as many as `/error-poke limit <n>` says. A turn the API answers ends the stretch: the next failure starts from 1 again and waits 5 seconds. At the limit the mod says so once and stops:

       error-poke: stopped after 99 continue prompts; the API keeps failing. Send a prompt to reset the count.

6. A prompt of your own resets the count too: from the composer, the bridge, the SDK or Slack, the follow-up Claude Code sends after an action of yours in its UI, or a key you press on the prompt-deck band. A prompt another plugin sends does not. The turn [cache-warm](../cache-warm) starts to keep the cache alive after a resume does no work, so when it dies nothing is continued.
7. With the [sidebar](../sidebar) open, these lines go into its stream instead, and the transcript stays clean. There `API error` and the usage limit's name are red, the count is faint (yellow once it is within 10% of the limit), and the stop line is red. Without the sidebar, the lines land in the transcript as above.
8. The prompt goes out with `$.prompt.submit({ text, asUser: true })`: the model reads it as your own words, without the `The error-poke plugin sent a message:` frame a plugin prompt carries. The pane still labels it as the mod's prompt, and every hook still sees it as one.
9. A prompt the engine drops or refuses (the session is busy, a stop is pending) is reported with one line, and nothing is sent again until the next failure.

What the mod reads is the engine's own `reason` value, and `/error-poke` prints how the last turn ended. If a failure you saw got no prompt, that line tells you which value the engine reported.

## Command

    /error-poke            on or off, the count, and how the last turn ended
    /error-poke on | off   on by default
    /error-poke limit <n>  at most n continue prompts in a row; 1 to 999, 99 by default, kept across sessions

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install error-poke@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=error-poke}, prompt.submit, turn.start, classic.SessionStart, classic.StopFailure, turn.complete
    ❯ ./register.ts calls: $.clock.after (via armPoke), $.clock.now (via armPoke), $.command.register, $.prompt.submit (via pokeIfOn), $.session.usage (via readLimitWait), $.sidebar.set (via toPerson), $.store.get (via readLimit, readSettings), $.store.set, $.ui.log (via toPerson)

Reach L2: it drives Claude.

    1. Reads:    how each main-loop turn ended, the origin of each prompt, and the text of one you send while a turn runs, to know its turn; the kind and the text of an API error, and after a rate limit the session's usage limits; no file, no command
    2. Runs:     nothing
    3. Sends:    one fixed continue prompt to your own session, as your own words, and one line to the transcript; nothing leaves the machine
    4. Persists: in $.store, the on/off setting and the limit; the count lives in memory for one stretch of failures
    5. Hostile input: the prompt text is a constant in the mod; no transcript or API text is copied into it

## Limits

- The mod goes by the engine's `reason`. An error the engine reports as something other than `error` gets no prompt; `/error-poke` prints the value so you can tell.
- A turn that failed before any output is continued the same way. The model may answer that it cannot tell how far it got, which is what the prompt asks for.
- The count and the waiting prompt live in memory, so a restart starts at 0 and a wait for a limit ends with the session.
- After a limit whose reset is more than a day away, or after any limit while `autoContinueAtUsageLimit` is off, Claude Code asks `What do you want to do?` and starts no turn while the question is open. The continue prompt waits behind it, so answer it (`Stop and wait for limit to reset`) before you leave.
- The reset time a gateway writes into its error text is not waited for, because the text names no time zone. A gateway that words its limit in another way gets the usual waits, up to 5 minutes each.
- Nothing is retried at the API level. The mod starts a new turn, so the failed turn's tokens stay spent.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
