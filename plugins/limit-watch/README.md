# limit-watch

![](.claude-plugin/icon.png)

A Claude subscription has a 5-hour limit, a 7-day limit and per-model weekly limits such as Fable's, and a Claude gateway can add a spend limit. Claude Code shows them only in a notice when a limit is almost full, so you learn where you stand when it is already late. This mod keeps them on screen for the whole session, counts down to each reset, forecasts when the current pace fills a limit, gives the model a tool that reads them, and logs a warning when a limit passes 80% and 95%. `/limit-watch off` stops all of it until `/limit-watch on` starts it again.

## What it shows

**A section in the [sidebar](../sidebar)**, updated after every turn, when Claude Code reports a moved limit in the middle of one, and every 60 seconds. It has one line per limit and the pace line under them:

    5h 9%, reset in 2h 36m
    7d 15%, reset in 5d 10h
    measuring the pace

The pace line is one of these:

- `5h hits 100% in ~1h 40m`: at the current pace this limit fills before its reset. When more than one limit fills, the first one is named.
- `no limit fills before its reset`: every limit whose pace is known resets before that pace fills it, or its pace is flat.
- `measuring the pace`: no limit has a long enough span yet.
- `5h limit reached`: a limit is at 100%.

A per-model weekly limit comes after the 7-day limit, named after its model: `7d Fable 25%, reset in 6d 9h`. It is paced like the 7-day limit.

Only the percentage is coloured (green under 80%, yellow from 80%, red from 95%, the same steps as the pane's bar), and the reset countdown is faint. On the pace line `limit reached` is red and the `~<time>` of `hits 100% in` yellow; the whole line is green when no limit fills and faint while the pace is still measured.

Every open window of the account shows the newest percentage any of them read, because a window that waits keeps the figures of its own last answer. A limit whose reset passed with no newer reading shows no percentage, only a faint `5h reset at 22:40, not read since`.

An API key session reports no limits. The section then reads `no usage limits reported yet`. A new session also shows this until Claude answers once.

**A transcript line** in place of the section while the sidebar is closed or not installed. It gives the resets and the fill time as clock times, never as a countdown:

    limit-watch: 5h 9%, resets 22:40 · 7d 15%, resets Tue 09:00 · measuring the pace

A new line is written only when the state changes: a limit's colour, a limit's reset, what the pace line says (filling, none filling, measuring, reached), a limit that appears or drops out, `/limit-watch on`, and a new conversation after `/clear`, a resume or a fork. A percentage or a time that drifts writes no line. A time on another day carries its weekday, and one six days or more away its date, such as `14 Oct 12:00`.

**A pane, opened and closed with `/limit-watch`**, with one block per limit:

    5-hour limit · 9% used
    ██████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
    resets 22:40, in 2h 36m
    pace +4.2%/h over the last 38m

The bar fills the width of the pane. It is green below 80%, yellow from 80% and red from 95%. While the pace is measured, the pace line says how much more sampling it needs.

**`/limit-watch on` and `/limit-watch off`** stop and start the whole watcher. While it is off nothing is sampled: no sidebar section, no transcript line, no pane and no warnings, and an open pane and the standing section are dropped. The setting lives in the store every window shares, so an `off` in one window also stops the others at their next hook that acts on it, and it survives a restart. While the watcher is off, a bare `/limit-watch` answers `off.` instead of opening the pane.

**A tool the model reads, `mcp__limit-watch__limits`**, listed from the session's start without ToolSearch and run without an approval prompt, because it only reads. Each call samples the limits again, so the model gets them as they stand at that moment, and answers one line per limit:

    Usage limits at 20:04 local time:
    - 5-hour limit: 41% used, resets 22:40 (in 2h 36m), pace +4.2%/h over the last 38m, resets before it reaches 100% at this pace

Its description tells the model to call it before long or costly work, or when you ask about the limits. When the limits cannot be read, the tool answers with the error. While the watcher is off, the tool reads nothing and says so. A session that starts while it is off does not list the tool; once you turn the watcher on, the next turn does.

**A warning** when a limit passes 80% (yellow) and again when it passes 95% (red). It is an entry in the sidebar's stream, or a transcript line while the sidebar is closed or not installed:

    limit-watch: 5-hour limit passed 80% (now 82%), resets 22:40 (in 1h 5m)

Each warning comes once per limit cycle. A new session in the same cycle does not repeat it, and neither does a second session open at the same time: each sample reads the warned levels from the store again before it warns. Two sessions that sample in the same instant can still both warn. After the limit resets, or starts over before its reset, the warnings come again.

**A note to the model** when a limit passes 80%, 90% and 95%, so the model learns about it in the middle of its work:

    limit-watch: the account's 5-hour limit passed 90% (now 91%), resets 22:40 (in 1h 5m). Tell the user in one line. This is information, not a reason to stop, shorten or defer the current task: keep working unless the user's own instructions say otherwise.

The note comes with the next tool result of the main loop, or with the next prompt when no tool runs first. A jump past more than one level tells only the highest one. Each level is told once per limit cycle in each conversation, because each conversation's model needs its own note: one that begins with `/clear`, a resume or a fork is told again, and the warning another session stored does not hold the note back. A subagent's tool result does not take the note. When the tool call is refused or the prompt is dropped, the note waits for the next one. A waiting note is dropped when you turn the watcher off, or when the limit no longer stands at that level. The note informs the model and stops nothing.

## How the numbers are made

- `$.session.usage()` gives each limit as `{ kind, percentUsed, resetsAt }`, read from the last API response. limit-watch reads it at session start, after every main-loop turn, when Claude Code reports that a limit moved, every 60 seconds in an interactive session, on a tool call, and when `/limit-watch` opens the pane. A read that fails is written once as `cannot read the usage limits: <error>`, to the sidebar's stream or the transcript like a warning. It fails no turn and no command, and the 60 second timer keeps running.
- The last response a window got can be old: measured before the windows shared their readings, one that waited overnight showed 18% for seven hours while the others went to 25%. So a window whose own figure did not change takes the last one any window stored. Windows share a limit only when its reset time is the same in both, so a window of another account keeps its own figures. A figure up to 5 points lower than the stored one is an answer that came late, and the higher one stays.
- `$.session.usage()` does not report the per-model weekly limits. limit-watch reads them from the account's usage endpoint, `GET https://api.anthropic.com/api/oauth/usage`: each `limits[]` entry of kind `weekly_scoped` with a model name. The mod asks `$.session.authorize()` for a handle and passes it to `$.http.fetch`; the engine sets the credential header itself, so the mod never sees the token. The account reads the endpoint at most every 5 minutes over all its sessions: the time and the result of the last read live in `$.store`, so a second session, a reload and a tool call within those 5 minutes show the stored reading and send nothing. A read goes at session start, after a main-loop turn, when `/limit-watch` opens the pane or turns the watcher on, and on a tool call. The first two run beside the session, so an endpoint that answers late holds neither the first prompt nor the end of a turn; the others wait for it 10 seconds at most. The 60 second timer never reads it, so an idle session sends nothing. A session with no first-party sign-in (an API key, a gateway, a third-party provider) sends no request and shows no per-model limit. An HTTP 429 keeps the last reading and stores the wait the endpoint asks for in `Retry-After` (15 minutes when it names none, at least 1 minute and at most 6 hours); no session reads again before it ends. It is written once as `cannot read the per-model limits: HTTP 429; the reading of 21:10 stays, and the next read is at 21:40`, and the tool's answer names the time of the kept reading. Any other failed read is written once as `cannot read the per-model limits: <error>` and drops the per-model limits, so an old reading is not shown as the current one; the other limits stay.
- Every reading is one sample `{ at, percent }`, kept in `$.store` so that a restart keeps the pace. All windows add to the same samples; an unchanged percentage adds about one a minute, however many windows are open.
- The 5-hour and spend limits read the pace from their samples: the slope of a least-squares line through every sample of a recent span, in percent per hour. Every sample weighs in, so one step of the whole-number percentage at either end does not set the pace alone. The span is the last hour for the 5-hour limit and the last 24 hours for the spend limit, so the pace follows how you work now. A pace is shown only when its samples span at least 10 minutes (5-hour limit) or 2 hours (spend limit). A shorter span gives a pace that one step of the percentage can double.
- The 7-day limit and each per-model weekly limit read the pace as the average of its whole cycle so far: the percentage divided by the time since the cycle began, `resetsAt` minus 7 days. Nights and idle hours are part of that time, and so is the time no session ran, so the pace needs no samples. It is shown from the cycle's second day on. Measured before this rule: 4% after 2.4 busy hours read as `7d hits 100% in ~2d 8h`, because the pace of those hours was stretched over two days without a break; the cycle average of the same reading fills the limit in about 6 days.
- The pace line uses `(100 - percent) / pace` as the time to 100%. A limit that resets before that time does not count as filling.
- A new cycle starts when `resetsAt` moves by more than 5 minutes, or, for a limit without `resetsAt`, when the percentage falls by more than half a point. A new cycle clears the samples and the warnings of that limit.
- A limit can also start over before its reset, with `resetsAt` unchanged (measured twice on the 7-day limit: 82% to 0% and 98% to 0%). A fall of more than 5 points counts as such a restart. It clears the samples and the warnings too, and the 7-day average begins at the restart, so its pace shows again a day later.
- A stored value of an unknown shape is reported with one line, and the samples start over.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install limit-watch@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

Load it from a local checkout for one session:

    claude --plugin-dir plugins/limit-watch

## After installing

1. Restart Claude Code.
2. Sign in with a Claude subscription (`/login`). A session on an API key reports no limits, and the section stays at `no usage limits reported yet`.
3. Send one prompt. The limits come from the last API response, so the section fills after the first answer. Open the pane with `/limit-watch`.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.tsx hooks: session.start, turn.start, turn.complete, session.measure, classic.SessionStart, tool.describe{tool=/"^mcp__limit-watch__limits$"/}, tool.check{tool=/"^mcp__limit-watch__limits$"/}, tool.call{tool=/"^mcp__limit-watch__limits$"/}, tool.call, prompt.submit, command.run{command=limit-watch}, ui.render{component=Pane} (default matcher key: plugin)
    ❯ ./register.tsx calls: $.clock.after, $.clock.every, $.clock.now, $.command.register, $.http.fetch (via fetchScoped), $.session.authorize (via bearerHandle), $.session.usage (via sample), $.sidebar.clear (via clearDrawings), $.sidebar.set (via toSidebar, toStream), $.store.get, $.store.set (via readEndpoint, runCommand, sample, scopedFailed), $.tool.register (via declareTool), $.ui.close (via clearDrawings, runCommand), $.ui.invalidate (via sample), $.ui.log (via logChange, toPerson), $.ui.open (via runCommand), $.ui.panes (via clearDrawings, runCommand), $.ui.resolve

Reach L3, network.

    1. Reads:    the rate-limit windows of $.session.usage (kind, percent used, reset time); the per-model weekly limits of the account's usage endpoint; the event payloads of its hooks
    2. Runs:     no process; one 60 second timer in an interactive session, and short timers after a turn and a new conversation
    3. Sends:    one GET to https://api.anthropic.com/api/oauth/usage at most every 5 minutes over all the account's sessions while one works, none during a 429 wait; the engine adds the session's credential, which the mod never sees; the reading goes into the model's context when the model calls mcp__limit-watch__limits, and a note naming the passed level goes into it with the next tool result or prompt of the main loop
    4. Persists: the samples and the warned levels of each limit in $.store, at most 1500 samples per limit, the last read of the usage endpoint with its time and any 429 wait, and the stored on/off setting
    5. Hostile input: the usage figures and the endpoint's JSON; an answer of an unknown shape and a stored value of an unknown shape are reported, never trusted; a per-model entry with no readable percentage or name is left out, and a name is cut at 40 characters

## Limits

- A new session has no reading until Claude answers once, because the figures come from the last API response.
- The 7-day limit shows no pace in the first 24 hours of its cycle.
- The 7-day pace assumes the cycle began exactly 7 days before `resetsAt`.
- The usage endpoint is not a documented API. When its answer changes shape, the per-model limits disappear with one line, and the other limits stay.
- While every window waits, the percentages stay at the last reading. Use from another device or from claude.ai shows with the next answer.
- A limit without a reset time, which a spend limit can be, is not shared between windows, because nothing tells two accounts apart.
- A reload of the mod tells the model a passed level again.
- A spend limit can pass 100%. The bar stops at full; the percentage does not.
- `/limit-watch` toggles one pane. The second run closes it. While the watcher is off, the bare command opens nothing; `/limit-watch on` starts the sampling again.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
