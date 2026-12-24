# cache-warm

![](.claude-plugin/icon.png)

Claude Code keeps your conversation in a prompt cache for one hour. Step away for longer, and the next message re-writes the whole context at the cache-write rate: on Claude Fable 5.2 that is $3.20 for 200k tokens, against $0.04 to read the same tokens from a warm cache. This mod keeps the cache warm for a window you choose, and shows you what a cold cache would cost.

It follows the behaviour of the cache-tax mod by Karan Bansal (karanb192/claude-code-mods), without its send guard. The code is new.

## What it does

**Keeps the cache warm.** `/cache-warm` arms a six-hour window. Inside it, 50 minutes after the main loop's last model request, the mod sends one tool-less `$.model.fork` over the session's own transcript. The server answers it from the cache, and that refreshes the hour. Every new request pushes the ping later, so a session you are actively using sends no ping at all. The first request of a session, and the first after `/clear` or a compaction, sets the ping as well, so even a tool call that runs past the hour inside the first turn gets its ping in the middle of the turn (measured: the ping went out while `sleep 110` ran, and the turn ended normally).

**Runs with no end under `always`.** `/cache-warm always` is not a window: the ping goes out every 50 minutes for as long as the session lives. The switch is one global key in the mod's own `$.store`, so every later session of every project starts the same loop at its start and after `/clear`. `/cache-warm stop` ends the loop in this conversation only, until `/clear`; the stop is kept in `$.store` under the session's id, so a reload of the module keeps it, and other sessions keep the loop. `/cache-warm off` turns `always` off for every session.

- Each turn's end keeps the last request's time in `$.store` under the session's id, and each ping keeps its own read there too. A module loaded into a running conversation (`/reload-plugins`, an update) therefore pings on time from the later of the two; a session kept warm by pings alone has a last turn older than its cache. When both are more than an hour old, the cache is gone, and the loop waits for the next turn instead of paying for a cold ping.
- The session's transcript is not used for this, because `/reload-plugins` writes a line of its own there and the file's last write would then look like a request (measured: a reload 90 seconds after the last turn would have set the ping 90 seconds late). Only a session with no time kept yet, one that ran an older version, reads the last write of its transcript once. Claude Code names the file's path (`$.session.info()`), so a shell `cd` or a config directory of your own does not move it. A transcript the mod cannot find, or a session that keeps none on this machine, is named in one line, a yellow entry in the sidebar while it is open, else in the transcript. A kept time or a transcript write later than the clock, as after the clock was set back, counts as no request, and the session's start deletes such a kept time.
- A ping that finds the cache gone stops this loop until the next turn. The write that ping paid for does not last until the next ping (measured: of the 25 pings that came one period after such a ping, all 25 found the cache gone again; of the 354 that came after a warm ping, 353 read it), so going on would pay for the whole context every 50 minutes. The next turn's own write lasts the hour, and that turn starts the loop again. A warm ping reads the context at the read rate, about $0.05 for 200k tokens, so an idle day of pings costs about $1.40.

**Stops when the cache is gone.** A warm ping reads the context and writes only its own few tokens. When a ping reads nothing, or writes a tenth of what it read or more, the cache was already gone and the ping itself paid for the write, so the mod counts that write in the session's tally, stops and shows why. It also stops when the API answers the fork with an error (the line names its status and kind), and when the fork is cut before it replies. When the engine has nothing to fork, as in a resumed process before its first reply, the window does not stop: it waits for the next reply, whose turn arms the ping again, and the line says until when the cache holds. A reply without text still read the cache, so it counts as a ping. Under `always` each of these stops holds only until the next turn, which starts the loop again.

**Sends no ping that comes too late.** After the computer slept past the hour, the cache is gone before the ping can go. The mod then sends none: the ping would pay for the whole context, and your next message would pay for it again unless it came within minutes. The window or the `always` loop goes on, and your next message's turn sets the ping. The mod also reads how long the API keeps each main-loop write. While Claude Code writes with the 5-minute lifetime, every ping 50 minutes later comes too late, so no ping goes out and a paid cold write arms no window, until a request writes with the one-hour lifetime again.

**Arms itself after a paid cold write.** Each model request is scored on its own: when the previous request sent a context larger than 20k tokens, and this one read less than half of it from the cache and wrote half of it or more, the mod counts that cold write and arms a six-hour window, unless a longer one is already armed. A turn's summed usage is not scored, because a turn of many warm requests sums to a large write that no single request paid. A ping whose fork was out while you ran `/cache-warm stop`, `/clear`, `/resume`, `/branch` or `always`, armed a new window, or the session compacted, writes only its stream line: its answer stops no window and changes no count, because it belongs to a state that is gone. One whose fork was out while you ran `/cache-warm off` writes nothing. Under `always` no six-hour window is armed, because the endless loop already keeps that cache.

**Does nothing while off.** `/cache-warm off` turns the mod off in every session of every project: the running window and its ping end, the sidebar section is cleared, `always` is turned off, and from then on the mod measures nothing, arms no window after a cold write, sends no ping or keep-warm message and writes no line. The switch is one global key in `$.store`, so a session in another window falls silent at its next message, turn or command. `/cache-warm`, a window such as `/cache-warm 90m`, or `/cache-warm always` turns it on again; any other command only answers that the mod is off. A fresh install is on. `/cache-warm stop` is the lighter command: it ends the running window in this session and keeps the mod on, so it still measures, and the next paid cold write arms a window again.

**Shows the state.** `/cache-status` prints the model, warm or cold, the context size, the cold price, the window, the break-even and this session's cold writes.

A message you send to a cold cache is never stopped or delayed. A resumed session whose cache has lapsed gets one line with the price of its first message. Claude Code dates the cache from the transcript's last reply, which a ping never writes, so that line is left out while the last ping the mod kept for the session read the cache within the hour.

**Sends a keep-warm message after a resume.** A resumed process cannot fork before its own first reply: `$.model.fork` answers `nothing-to-fork` (measured with a headless `claude --resume`). So no ping can go out, and a session you closed and opened again 30 minutes later would lose its cache at the hour unless you wrote something. When an interactive session is resumed while a window or `always` runs, its context is 50k tokens or more and its cache still holds, the mod therefore sends one message three seconds after the resume, with `$.prompt.submit({ text, asUser: true })`, so the model reads it without the plugin frame:

    This message was sent by the cache-warm plugin, not by the person. The session was resumed, and a resumed session can keep its prompt cache warm only after a reply. Do not run a tool or continue a task. Reply with the single word: warm

A session started with `--fork-session` (with `--resume` or `--continue`) has no reply of its own to fork either, so it gets the same message under the same conditions. Its new session id holds no window of the session it came from, so only `always` reaches it.

A message the engine drops or refuses is reported as a failed ping.

This is a real turn: it reads the cache, the model answers one word, the pair stays in the conversation, and its end arms the ping again. Nothing is sent when the cache is already gone (your next message pays the same write anyway), in a `-p` run, or when you sent a message within those three seconds. Other mods see it like any other turn: `desk-notify` shows its turn-end notification, and `task-poke` sends no continue prompt after it, because it waits for your own first message. Measured in a resumed interactive session of 116k tokens: the message went out at the resume, the model answered `warm`, and the next ping forked and read 117k tokens. A resume can break part of the prefix on its own (that session re-wrote 42k of the 116k; another, resumed 40 minutes after its last ping, 4k); the keep-warm turn pays that write at the resume instead of your first message. The three seconds count from the later of the two start hooks, `classic.SessionStart` and `session.start`, because they settle in no fixed order: with every mod of the marketplace loaded, `session.start` settled four seconds after `classic.SessionStart` (measured), and a wait started by the first alone found a session that had not started and sent nothing.

**Follows you to another conversation.** `/resume` and `/branch` inside a running session open another conversation, and the mod moves there with you:

- The conversation you leave keeps its window in `$.store` and gets no ping while you are away. Come back before the window ends and it runs on, as it does after a `claude --resume`.
- The conversation `/resume` opens runs its own stored window, or none.
- `/branch` takes the running window along, with the time it has left and its ping period, because the branch holds the same context. The conversation it came from keeps its own copy.
- `always` runs in each of them. A `/cache-warm stop` you gave under `always` holds in a branch of that conversation too.
- The keep-warm message goes out here under the same conditions, because there is nothing to fork here either. Measured: a fork answered `nothing-to-fork` right after `/branch`, after a `/resume` of a conversation another process wrote, and after a return to a conversation of the same process with a turn elsewhere in between.

## Commands

    /cache-warm               keep warm for six hours
    /cache-warm 90m           keep warm for a window of your own (also 2h30m)
    /cache-warm always        keep the cache warm with no end, in every session of every project
    /cache-warm 6h every 2m   ping every two minutes; a test setting from 1m to 55m, forgotten after this window
    /cache-warm status        the window's state in one line
    /cache-warm stop          end the window here and keep the mod on; under always, end the loop in this conversation until /clear
    /cache-warm off           turn the mod off in every session: no ping, no measuring, no line
    /cache-status             the card

## What it shows

**A `cache window` section in the [sidebar](../sidebar)** while the mod is on. It stays for the session and is rewritten at every change:

    cache window
    5h 10m left · ping in 37m · last ping read 200k $0.05 (05:42)

    cache window
    stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone

The `last` part names the last request that read the cache, a ping or a main-loop turn, whichever came later: `last ping read 200k $0.05` or `last turn read 250k $0.07`, never both. A turn's figures cover the whole turn, every request summed. The time in brackets is when that answer came, in local time; one from an earlier day carries its day and month, as `(22 Sep 23:10)`. The record is kept in `$.store` under the session's id, so `/reload-plugins` or an update shows it again at once.

While a window runs, an interactive session redraws the line every minute, so the time left and the time to the next ping count down between turns and pings, and the `last` part stays on the line. The last minute before a ping reads `ping now`, because minutes are rounded and the line is drawn once a minute; while the ping's fork is out it reads `pinging…`. When the engine has nothing to fork, the line says so instead of counting down:

    cache window
    always · no ping before the next reply · cache holds until 19:16

It reads `cache ended at 19:16` or `cache is gone` there once the cache no longer holds, and while Claude Code writes with the 5-minute lifetime it says why no ping goes:

    cache window
    always · no ping, the cache lives only 5m and the ping period is 50m

While the sidebar is closed or not installed, the state goes to the transcript instead, with dated clock times and no countdown, and only when it changes: a window armed or ended, a stop, a reply awaited. Neither a minute's redraw nor midnight writes anything there:

    on until 11 Dec 14:30, a ping 50m after the last request
    always on, a ping 50m after the last request; no ping before the next reply, cache holds until 11 Dec 19:16
    stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone
    no window

**One stream entry per ping attempt** while the sidebar is open. It is also kept in the sidebar's log file (`~/.claude/sidebar/<project>-<date>.log`), so you can read back later whether a ping went out and what it did; with the sidebar closed the same text is a transcript line:

    ping sent · read 901k · wrote 0 · $0.45
    ping found the cache gone · read 0 · wrote 180k · $3.60
    ping not sent: the conversation has no reply to fork yet; the ping waits for the next reply, and the cache holds until 19:16
    ping not sent: the cache ended at 19:16, before the ping could go; your next message writes it again, and the ping waits for its reply
    ping failed: the ping failed, the API answered 529 (overloaded)
    keep-warm message sent: the session was resumed and its cache holds until 19:16; a resumed session pings only after a reply

In the section only the time left (or `always`) is coloured: yellow when the window ends sooner than one ping period, green while it holds, faint while it waits for the first turn. The ping details after it are faint, and a stopped window shows its `stopped:` front in red with the reason in the default colour.

A stop reason stays for one turn. At the next turn the section shows the idle line instead: faint, except for a paid `N cold writes paid $X`, which is yellow. That way the pane shows a measurement of now, not the last sentence of a window that ended. The reason stays in the transcript:

    cache window
    no window · 2 cold writes paid $6.30 · context 315k tokens

A window that runs out of time is armed again by your next message, as long as the one that ended and with the same ping period, and the idle line says so while it waits:

    cache window
    no window · 6h again at your next message · 1 cold write paid $4.01 · context 201k tokens

    cache-warm: the 6h window ran out; this message arms another one. /cache-warm stop stops it.

Only a window that ran out of time comes back. One that a ping stopped does not: the cache is already gone there, and the cold write of your next message arms its own 6h window. `/cache-warm stop` and `/cache-warm off` forget a window waiting to come back. Under `always`, a window you armed with `/cache-warm` gives way to the endless loop when it runs out, and its ping period is forgotten.

Under the window the section holds a second, faint line: the last transcript line, shortened, with the cost of a cold write in yellow. The window line says how long the cache is kept; the second line says what the mod did last:

    cache window
    6h left · ping in 50m
    cold write 201k tokens paid ($4.01)

**The card** of `/cache-status`:

    claude-fable-5-1
    state       warm, 42m left
    context     200,502 tokens
    cold cost   $4.01 to re-write it (warm turn $0.05)
    keep warm   on, 5h 10m left · ping in 37m · last ping read 200k $0.05 (05:42)
    break-even  up to 80 pings at the read rate cost one cold write, about 2d 18h of idle at one ping per 50m
    session     1 cold write paid, $4.01

**One transcript line**, not sent to the model, when a cold write arms the window or a resume starts cold. While no window runs and `always` is off, the line goes to the sidebar's stream instead; while the sidebar does not take it, it goes to the transcript. The transcript lines of a `/resume` or `/branch` inside a running session come one second later, once the new transcript is on the screen.

**One line when timed work or a hook fails**: the ping step, the keep-warm message, or the session start, prompt, request, turn end or compaction step, with the error, as `the prompt step failed, <error>`. It is a yellow entry in the sidebar while it is open, else a line in the transcript. A failed hook does not stop its event: the message, the request, the turn's answer, the resume or the compaction still goes on. When the event itself fails, for example a compaction that Claude Code could not finish, its error reaches you as it came, with no line from the mod. A session start, prompt, request, turn end or compaction step that fails the same way again writes no new line; a failure of another kind writes its line at once. The minute's redraw writes its line, `the minute's redraw failed, <error>`, once per failure streak, again after a redraw that ran through, and at once when it fails another way.

## Prices

The table in `hooks/pricing.ts` holds the cache-read, 1-hour cache-write and output rates of every model on the Anthropic pricing page, read in December 2026. A model id takes the first family it contains, so `claude-opus-4-1` is priced as Opus 4.1 ($1.50 / $30 / $75) and `claude-opus-4-8` as Opus 4.8 ($0.50 / $10 / $25). `claude-opus-5-6` and `claude-opus-5-5` also contain `opus-5`, so their own rows come first: Opus 5.6 and Opus 5.5 are $0.20 / $8 / $20, cheaper than Opus 5. Fable 5.2 is $0.20 / $16 / $40, Sonnet 5.6 and Sonnet 5.5 $0.10 / $4 / $10. Haiku 5.5 is $0.01 / $0.20 / $0.50, and a request whose prompt (input, cache reads and cache writes) is over 100,000 tokens pays $0.05 / $1 / $2.50 on all of it; the mod decides that by the context, one request's prompt, never by a turn's usage summed over its requests. A ping is priced in full: the cache read, its cache write, its uncached input at the base rate (half the 1-hour write rate) and its output. Its write takes the 1-hour rate, because the usage of a fork does not name the lifetime of what it wrote; a 5-minute write bills less ($5 instead of $8 per million tokens on Opus 5.6), so a ping that found the cache gone may cost less than its line says. An unknown model shows `n/a`.

Fast mode bills Fable 5.2, Opus 5.6, Opus 5.5, Opus 5 and Opus 4.8 at their own base rates ($16 for Fable 5.2, $8 for Opus 5.6 and 5.5, $10 for Opus 5 and 4.8), with the cache multipliers applied on top. The mod prices Fable 5.2 at $0.40 / $32 / $80, Opus 5.6 and 5.5 at $0.40 / $16 / $40 and Opus 5 and 4.8 at $1 / $20 / $50 while the `fastMode` setting, which `/fast` writes, is on. It reads the settings at the session's start and at the end of each main-loop turn, so a `/fast` counts from the next turn. With `fastModePerSessionOptIn` set to `true`, every session starts with fast mode off, so the standard rates apply. Any other model keeps its standard rates, and the card mentions fast mode only when the rates changed:

    claude-opus-5-5 · fast mode rates (the fastMode setting)

On a subscription the dollars are a yardstick, not your bill. How a cache read counts against the 5-hour and weekly limits is not documented.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install cache-warm@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

To load it from a local checkout for one session:

    claude --plugin-dir plugins/cache-warm

## After installing

1. Restart Claude Code.
2. Disable every other keep-warm mod, for example `claude plugin disable cache-tax@claude-code-mods`. Two keep-warm mods in one session send two pings per idle stretch.
3. Check once that a ping reads your cache, as "Prove it on your own session" below describes.
4. To keep the cache warm with no end, run `/cache-warm always` once. The switch is global: every later session of every project starts the loop by itself, `/cache-warm stop` ends it in one conversation, and `/cache-warm off` ends it everywhere. Without it, a window is armed only by `/cache-warm` or after a paid cold write.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, prompt.submit, command.run{command=cache-warm}, command.run{command=cache-status}, turn.step, turn.complete, session.compact
    ❯ ./register.ts answers its own command: command.run{command=cache-warm}
    ❯ ./register.ts answers its own command: command.run{command=cache-status}
    ❯ ./register.ts gating hook with .catch: classic.SessionStart
    ❯ ./register.ts gating hook with .catch: prompt.submit
    ❯ ./register.ts gating hook with .catch: session.compact
    ❯ ./register.ts calls: $.clock.after (via arm, scheduleKeepWarm, toTranscript), $.clock.every, $.clock.now, $.command.register (via registerCommands), $.fs.exists (via seedFromTranscript), $.fs.stat (via seedFromTranscript), $.model.fork (via forkPing), $.prompt.submit (via keepWarmAfterResume), $.session.id (via isLoaded, readStored), $.session.info (via seedFromTranscript), $.session.model (via readStored), $.session.usage (via measure, startStored), $.settings.read (via readFast), $.sidebar.clear (via silence), $.sidebar.set (via streamEntry, toSidebar), $.store.delete (via clearSession, forgetOldWindow, forgetWindow, prune, pruneRequests, turnOff, turnOn, unhalt, writeWindow)
    ❯ ./register.ts calls: $.store.get (via isOn, prune, pruneRequests, readAlways, restore, seedLastRequest, turnOn), $.store.keys (via prune, pruneRequests), $.store.set (via afterTurn, keepLastRead, moveSession, stopHere, turnOff, warmCommand, writeWindow), $.ui.log (via toStream, toTranscript)

Reach L2: it drives Claude.

    1. Reads:    the time of each main-loop model request; the token counts of each main-loop request, of each turn and of each ping, their model id, and the cache lifetime of each main-loop write; the live context size; the origin of each message, to arm a window again; the resume fields Claude Code computes for settings hooks; the session id and model; the last write time of the session's own transcript file, at the path Claude Code names, once when the module loads into a running conversation; the fastMode and fastModePerSessionOptIn settings, at the session's start and at each turn's end; its own $.store. It never reads a prompt's text, a file's content or a tool result.
    2. Runs:     one $.model.fork per idle stretch while a window or the always loop runs, 50 minutes after the last request unless the test setting is used (1 to 55 minutes); nothing at all while off; no fork once the cache has ended; a ping that found the cache gone ends the window, and under always stops the loop until the next turn; after a resume of an interactive session whose cache still holds, one keep-warm message as your own words, which is a real turn
    3. Sends:    the fork, an API request over the session's own transcript with a fixed one-line prompt, and after a resume the fixed keep-warm message as a turn of the conversation
    4. Persists: in $.store, the window end and length, the ping period and the last main-loop request's time and the last ping or turn read (tokens, cost, time) under this session's id, a stop of the always loop under this session's id (deleted at /clear, at the next always or window command, and a week after it was set), and two global switches, always, which the endless loop needs no window key beside, and enabled, false while the mod is off; this session's ended window is deleted at stop, and every session's ended window at the next start of any session; another session's request time and last read once they are an hour old, and any session's once they are later than the clock; the cold-write tally lives in memory and ends with the session
    5. Hostile input: the only text it parses is the argument of /cache-warm, matched against a duration pattern and four words; the fork's prompt is a constant, so nothing crafted can reach it; a stored value the mod never writes (a window end that is no number, a period outside 1 to 55 minutes, a record of another shape) and a kept time later than the clock read as absent; a session start deletes a window end that is no number, every kept time later than the clock, and another session's record of another shape

## Prove it on your own session

The mock-clock tests prove the timer and the scoring, not that a fork reads the main cache. One ping proves that. In a warm session:

    > Reply with one word: ready
    > /cache-warm 1h every 1m

After a minute the sidebar section, or `/cache-warm status`, should read `last ping read <close to your context> $...`. A `stopped: the ping read ...` line means the fork did not share the cache, and the mod has already stopped. `/cache-warm stop` ends the test.

## Limits

- After its module loads or the conversation changes, the mod takes the cache lifetime as one hour or as it last was, until the next request names it. Under the 5-minute lifetime one ping can therefore go out and find the cache gone.
- A warm ping only proves the cache was warm at that moment. A model or effort switch, an edited CLAUDE.md or a changed tool list breaks the prefix no matter the time, and your next message pays.
- A ping always runs on the session's model, the one `/model` shows. While [plan-split](../plan-split) sends the main loop to another model, a ping keeps the session model's cache warm and not the one the main loop reads, so it costs money and saves nothing. Turn one of the two off, or choose the model you work in most with `/model`.
- A ping's output cannot be capped; a model at high effort may think before it answers. The `last ping` part prices what the ping really billed.
- The resume logic is covered by hook tests that raise `classic.SessionStart` with the resume fields, and by a live check of a resumed interactive session in tmux. Whether a resume keeps the whole prefix is out of the mod's hands: it re-wrote 42k of 116k tokens in one measured session and 4k in another.
- The cold-write tally is per session and lives in memory. `/clear`, `/resume` and `/branch` empty it.
- A command the store refuses fails and changes nothing in the session. `/cache-warm off` is the exception: it stores the switch first, so every session falls silent even when a later delete fails, and the window it could not delete is deleted at the next start or turned-on command. A window that a ping or its end stops stops in this session even when the store refuses to delete it; a line says so, and a reload of the session brings the window back and pings it.
- A store that cannot be read at the session start is said once, and the commands and the minute's redraw still start. No hook writes a window or a time before this session's stored state is read: each later message, turn or command reads it again, and the first that reads it runs the stored window.
- Once the store holds the `always` switch, `always` is on even when a later step fails. The answer, or a line at a session start, says what failed: the store kept the end of the window the session had (it comes back when another session turns `always` off and this one reloads), or the ping was not set (the first one goes a period after the next turn).
- Fast mode is read from the `fastMode` setting, the saved preference, not from the request. The mod does not see Claude Code fall back to standard speed within a session (a fast mode rate-limit cooldown, usage credits that ran out, an organization that turned fast mode off). Those turns bill standard rates while the mod prices them as fast.
- Whether a ping, a `$.model.fork`, runs at fast speed while the session does has not been measured; the mod prices it at the session's rates.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
