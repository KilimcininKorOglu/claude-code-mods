# session-watch

![](.claude-plugin/icon.png)

How full the context is, what the session cost, which effort the last request went out with and what state the branch is in are spread over `/context`, `/cost`, `/model` and a git call, and none of them stays on screen. This mod keeps this session's state in the [sidebar](../sidebar): context fill, token totals, cost, model and effort, the Claude Code version, the other sessions of this machine, and the git branch and status.

## What it shows

**A section at the top of the sidebar** (`order: 5`), measured in a live session:

    session-watch: session
    ctx 8% · 81k / 1.0M · CR 74k · CW 7k · CH 91%
    tokens T 81k · I 2 · O 8 · TH 5 · CR 74k · CW 7k · CH 91%
    cost $0.07
    model opus-5-5[1m] · effort medium
    Claude Code 2.1.282
    sessions: 2 others · 1 busy · 1 idle
      cors-fix
    main · 1 untracked · no upstream

- `ctx`: the input tokens of the last reply over the model's context window, and their share. Green under 50%, yellow from 50% to 80%, red above 80%. The engine reports all three (`$.session.usage().context`); the mod computes none of them. After it come the cache read and cache write tokens of the main loop's last model request, the one that holds the window now, and that request's cache hit (`CH`, the same measure as on the tokens line). The request's uncached input (in a cached session the few tokens past the cache, often 1 or 2) and its output are left to the tokens line. A subagent's request has a window of its own and does not change the line. Only the percentages are coloured. Before the first reply the line reads `ctx: no reply yet`.
- `tokens`: the session's totals: `T` all, `I` input, `O` output, `TH` the thinking tokens, a part of `O`, `CR` cache reads, `CW` cache writes, and `CH` the cache hit: the share of the input tokens read from the cache, `CR / (I + CR + CW)`, rounded down so a session with any cold write never reads 100%. Only the percentage is coloured: green from 90%, yellow from 70% to 90%, red under 70%. It is left out before any input. A session with no totals kept reads them once from its transcripts (the main loop's and each subagent's), counting each model response once, and every turn after that adds its own, a subagent's too. A request no transcript records counts as it returns: a plugin's own model call (`$.model.fork`, `$.model.complete`, such as the fork memory-save runs at each turn's end) and a compaction's summary. Measured: a fork of 16 input tokens and a completion of 14 raised `I` from 2 to 32, and a fork fires no `turn.complete`, so it counts once. The totals are kept in `$.store` per session, so a reloaded module goes on from them. While the transcripts are read the line reads `tokens: reading the transcripts`. Measured in a resumed session: the totals equalled the `/cost` row of the session's model, `6 input, 19 output, 222.3k cache read, 21.5k cache write`.
  No hook's usage carries the thinking tokens (measured: a request's hook usage held input, output and cache counts, and its transcript line held `output_tokens_details.thinking_tokens: 8` beside them). So `TH` is read from the transcripts: once in full, then only what each transcript gained since the last read. Totals kept before `TH` existed keep their counts, because those hold the plugin model calls no transcript records, and read the thinking alone from the transcripts once.
- `cost`: the session's cost in US dollars, as `/cost` totals it.
- `model`: the main loop's model, and the effort of the main loop's last model request: `low` to `max`, a budget, `no effort setting` for a model without one, or `effort: not read yet` when nothing names one. Before the first request, the line shows the effort the transcript's last response recorded (a resumed session), else `CLAUDE_CODE_EFFORT_LEVEL`, else the settings' `effortLevel`. When a hook beneath session-watch sent that request at another effort than the session's setting, such as effort-auto, the line shows both, the setting faint: `effort low (session medium)`. The model's name is coloured by family, the dearest the warmest: opus red, fable yellow, sonnet green, haiku faint. The effort level is coloured by how hard it asks: `low` faint, `medium` green, `high` yellow, `xhigh` and `max` red. Colouring one word needs a current sidebar; an older sidebar draws the line in one colour.
- `Claude Code`: the engine's version.
- `sessions`: the other live Claude Code sessions of this machine, which spend the same account's usage limits: how many, the busy ones counted in yellow, the idle ones counted, then each busy one by name on its own indented line (at most three, the rest as `+N more`). Read from Claude Code's registry, `<config dir>/sessions/<pid>.json`; a file whose pid no longer runs (a crashed session leaves it) is left out, checked with one `kill -0`, which sends no signal. No other session writes no line.
- The git line: the branch (or `detached at <sha>`), the staged, modified, untracked and conflicted files, and the commits ahead of and behind the upstream (`↑1 ↓0`, or `no upstream`). Only the state is coloured: `clean` green, each count of changed files yellow and a conflict red, a commit count yellow above zero and faint at zero, and `no upstream` faint. Outside a repository it reads `git: this folder is not a git repository`, also where git itself speaks another language, because git runs in the C locale.

**A transcript line** in place of the section while the sidebar is closed or not installed:

    session-watch: ctx 56% · 557k / 1.0M · $0.11 · CR 557k · CW 502 · CH 99% · main*

It holds the context fill, the cost, the cache split of the main loop's last request as the section's ctx line has it, and the branch; the split is the last response's the transcript recorded until the session's next request, and the branch is left out outside a git repository. A `*` after the branch marks a tree with changes. A new line is written only when the context's colour (green under 50%, yellow up to 80%, red above) or the git state (the branch, or a tree that turned clean or changed) differs from the last line, so a fill or a cost that drifts inside the same colour adds no line. The cache hit's colour writes no line of its own, because it changes many times an hour. Nothing goes to the transcript while the sidebar holds the section.

## When it reads

- At session start.
- At the end of each main-loop turn.
- After each Bash command that names `git`, so a commit, checkout or pull shows at once.
- Every 10 seconds in an interactive session, so a change made outside the session (a checkout in another terminal) shows too. Measured with the earlier 30-second timer: a file staged from outside turned `1 untracked` into `1 staged` within one tick.
- After a plugin's own model call (`$.model.fork`, `$.model.complete`) or a compaction, so memory-save's fork at a turn's end shows at once.
- At `/session-watch`, which also prints the section's lines.

Each reading runs `git status --porcelain=v2 --branch` once in the directory the session started in, with `GIT_OPTIONAL_LOCKS=0`, so it never holds the index lock a `git add` or a commit needs. The section is redrawn from a timer, one reading at a time, so no command, turn end or session start waits for a `git` that hangs. What is asked while a reading runs shares one more reading after it.

A `kill -0` that fails or does not answer within 10 seconds leaves the last list of the other sessions in place, and the next reading checks them again. A step that fails is said once in a conversation, in the sidebar's stream, or in the transcript while the sidebar is closed or not installed. A step that works again and then fails the same way writes no second line.

## Command

    /session-watch    the section's lines, read now

The mod is always on. It has no enabled setting and no off command, because it only shows this session's state and writes nothing but the token totals it keeps.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install session-watch@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Install the [sidebar](../sidebar) mod and open it with `/sidebar`. Without it the mod writes its state to the transcript when it changes.
3. Install `git`. Without it the git line reads the error.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, turn.step, turn.complete, model.fork, model.complete, session.compact, tool.call{tool=Bash}, command.run{command=session-watch}
    ❯ ./register.ts calls: $.clock.after, $.clock.every, $.command.register, $.env.get (via configDirOf, readTail), $.fs.exists (via readTail, registered, registryText, transcriptsOf), $.fs.list (via registered, transcriptsOf), $.fs.read (via registryText), $.fs.stat (via tailWithResponse, transcriptsOf), $.process.run (via livePids, readGit, tailWithResponse), $.process.spawn (via followOne, readTotals), $.session.id, $.session.model (via readNow), $.session.root, $.session.usage (via readNow), $.session.version, $.settings.read (via readTail), $.sidebar.set (via show, toPerson), $.store.get (via keepTotals, startTotals), $.store.set (via keepTotals), $.ui.log (via show, toPerson)
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: CLAUDE_CODE_EFFORT_LEVEL, CLAUDE_CONFIG_DIR, HOME

Reach L2, it runs git, kill (only as `kill -0`), head and tail.

    1. Reads:    the session's usage figures (context, cost), model, id, start directory and engine version; the other sessions' registry files under <config dir>/sessions/*.json (pid, session id, status, name, start directory; never the .key files beside them); each turn's token counts, the usage of each plugin model call and compaction, and each request's effort setting; the effort and the token split the main transcript's last response recorded, from its last 256 KiB (1 MB, then 4 MB, when that holds no response), or else CLAUDE_CODE_EFFORT_LEVEL or the settings' effortLevel, once at the session's start; the text of each Bash command, to see whether it names git; once per session with no totals kept, the session's transcripts under <config dir>/projects/, only their model responses' usage
    2. Runs:     git status --porcelain=v2 --branch in the session's start directory, at each reading; kill -0 <pids> on the other sessions' pids, at each reading, which checks that they run and sends no signal; head -c <size> on each transcript, once; tail -c +<offset> on the main loop's transcript after each of its requests and on every transcript that grew at each turn's end, for the thinking tokens no hook reports; tail -c 262144 on the main loop's transcript at the session's start, for its last recorded effort and split, again with 1048576 and 4000000 when no response is found, and again at each reading until one is; one 10 second timer in an interactive session
    3. Sends:    nothing leaves the machine
    4. Persists: the token totals of the last 20 sessions in $.store
    5. Hostile input: git's output is parsed by line shape and only counted; a transcript row is parsed as JSON and only its five token counts are added, a count of another type adding nothing; a registry file is parsed as JSON and skipped when its pid is not a positive 32-bit whole number or its session id is not a string; a stored value of another shape reads as none

## Limits

- The engine's own side calls (part of the `haiku` row in `/cost`) reach no hook and are not counted; measured, 888 of 902 haiku input tokens in a probe session. `$.model.classify` reports no usage and is not counted either. `cost` counts every request.
- A plugin's model call or a compaction made before the module loaded left no record, so a session open before the install misses them for good.
- A turn that ran across the moment the transcripts' sizes were read can be counted twice: its responses written before that moment are read from the transcript, and its `turn.complete` adds the whole turn.
- The session's setting is read before each main-loop request; the effort the request went out with is read after it, from the chain's trace (`next.trace`, the deepest link's input). Measured with the sidebar open: a session set to `medium` whose turn effort-auto sent at `low` read `effort low (session medium)`, and the next turn, not rated, read `effort medium`. When the main loop's turn ends, the line goes back to the setting alone, because a changed effort lasts one turn at most. While a turn's first request runs, the line shows the setting alone, because what that request went out with is known only once it has run. A subagent's own setting is not shown.
- `git status` reads the directory the session started in; a Bash `cd` into another repository does not move it.
- A Bash command that runs git through a script without naming `git` refreshes the git line only at the turn's end or the timer.
- The other sessions are checked with the `kill` program. A minimal Linux image can lack it (`debian:stable-slim` does); there the mod says once that they were not read and shows no `sessions` line.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
