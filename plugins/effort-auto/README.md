# effort-auto

![](.claude-plugin/icon.png)

One effort setting never fits a whole session: `max` wastes minutes and tokens on "thanks", `low` rushes an architecture question. This mod has a small model rate how hard each of your prompts is, and runs that turn, with the subagents it starts, at the matching effort. You can limit the levels a rated turn runs at. The next turn starts again from the session's own effort, so nothing has to be set back.

## What it does

1. Each prompt you type while the session is idle goes to haiku first, at its lowest effort, with one question: how much reasoning does this request need? Haiku answers one word: `low`, `medium`, `high`, `xhigh` or `max`. Of a prompt over 4,000 characters it reads the first 2,000 and the last 2,000, because a request often comes after a pasted log. Measured: an answer in about 0.7 seconds.
2. A prompt that asks for a level by the level's own word gets that level instead of a rating, whatever language the rest of it is in: "bunu max ile çöz", "use high effort", "effort: low". Only the five level words name a level. A prompt that calls the work hard or easy, asks to think carefully, or says "yüksek effort" or "maximum effort" is rated. Haiku answers `named` and the level, and the mod keeps that answer only when the prompt holds the level's word, because haiku also answered `named` for prompts that only called the work hard. Measured with three runs per prompt: nine prompts that name a level got it 27 of 27 times; eight that call the work hard or easy, or use a level word in another sense ("a medium sized image", "the max value of the counter"), were rated 24 of 24 times. For "yüksek effort" haiku answered `named high` 3 of 3 times, and the word check read those answers as ratings. For some prompts, "minimum effort yeter: README düzelt" among them, haiku writes its reasons before the level, so the mod looks for the level in the last line of the answer, then in the first.
3. `/effort-auto levels low medium max` limits the levels a rated turn runs at. A rating outside them moves to the nearest allowed level, the higher of two equally near ones: with `low medium max`, a `high` rating runs at `medium` and an `xhigh` rating at `max`. A level the prompt names runs even when it is not allowed. Haiku still rates on the whole scale and is not told the allowed levels: told only `low` and `medium`, it answered `named max` for "the max value of the counter overflows at high load; find why" 3 of 3 times, while with the whole scale it rated the same prompt 6 of 6 times. `/effort-auto levels all` lifts the limit, which is the default.
4. A prompt that only sends the work on, such as "go on", "yes, do it" or "devam et", runs at the level of the last rated turn in the same conversation, because haiku does not see the work it goes on with. A level that is no longer allowed moves to the nearest allowed one, and a level a prompt named stays. When no turn of the conversation was rated yet, the turn runs at the session's effort. Haiku answers `same` for such a prompt. Measured with three runs per prompt: 16 short prompts of this kind got `same` 48 of 48 times, and "devam et, max effort ile" got `max` 3 of 3 times.
5. Every model request of the main loop in that turn goes out at that level, whether it is below or above the session's own effort. A later request of the turn that Claude Code sends at another effort keeps it. Measured: after the model ran a skill whose definition names an effort, the next request carried the skill's effort.
6. A subagent a rated turn starts runs at the turn's level for its whole run, also when it goes on in the background after the turn ended, and so does a subagent it starts. Measured: when only the main loop's requests were changed, a subagent's requests still carried the session's effort. A subagent whose first request carries an effort other than the session's has an effort of its own in its definition, and keeps it.
7. Nothing is written to the session's settings. When the turn ends, the next one starts from the session's effort again, unless its own prompt gets rated.
8. A task notification, a plugin's prompt, or a prompt you type over a running turn is not rated, so its turn and its subagents run at the session's effort. A slash command and a prompt with `ultrathink` in it are not rated either, and keep the effort Claude Code gives them: a skill can name its own, and `ultrathink` raises the turn to `xhigh`.
9. If haiku does not answer within 8 seconds, or answers something that is neither a level nor `same`, the turn runs at the session's effort and one line says so: a yellow entry in the sidebar while it is open, else in the transcript.
10. You see the level of each rated turn and the allowed levels. With the [sidebar](../sidebar) open, it is a standing section of two lines that stays for the whole session. A level is faint for `low`, green for `medium`, yellow for `high` and red for `xhigh` and `max`, the same colours session-watch gives the effort. While a turn runs, the first line shows that turn's effort beside the session's own; between turns, the effort of the last turn that ended. The second line shows the allowed levels:

       this turn high · session low
       allowed low · medium · high · xhigh · max

       last turn max (named) · session low
       allowed low · medium

   A level the prompt named has a faint `(named)` after it, a level that goes on from the last rated turn a faint `(same)`, and a turn that is not rated shows the effort Claude Code gave it with a faint `(session)` after it. After a slash command with an effort of its own, or an `ultrathink` prompt, that is the turn's effort, and the line shows it as the session's too until the next turn. A `/clear`, a resume and a fork take the last turn's effort off the first line and leave no level to go on from. `/effort-auto off` takes the section down. With the sidebar closed, a rated turn writes one transcript line at its start:

       effort-auto: this turn max (named) · session low

In the live check on Sonnet 5.5 with `levels low medium` and the session at `low`, a prompt that called the work hard and asked for an Explore subagent ran at `medium`, and so did the subagent's requests. "bunu max ile çöz" with a general-purpose subagent ran at `max`, and so did the subagent's requests.

## Only where the prompt cache survives

An effort change can rewrite the whole prompt cache, and rewriting a long conversation costs more than the turn gains. So the mod changes the effort only on the models that keep the cache across an effort change: Opus 5.5, Opus 5.6, Sonnet 5.5, Sonnet 5.6, Fable 5.1, Fable 5.2 and Haiku 5.5. On every other model it changes nothing, and while the session runs on such a model, no prompt is rated at all. The mod asks for the session's model at each prompt, so a `/model` counts from the next prompt on. A subagent's request is checked by its own model the same way. In a live check on Sonnet 5, every request went out at the session's effort, a subagent's too.

Measured with the same conversation and an effort change from one turn to the next:

    Opus 5.5   high → low, low → max    cache read 58,408 each time, as at the same effort
    Sonnet 5   high → low, low → max    cache read 0, the whole conversation of about 73,700 tokens written again

Measured the same way, a medium turn first as the control:

    Sonnet 5.5  medium → high, high → low   cache read 58,417 each time and about 5,500 written, as at the same effort
    Sonnet 5    medium → high               cache read 0, about 73,700 tokens written again

Measured with headless turns of one conversation, two low turns first as the control:

    Fable 5.2   low → high, high → low   cache read 35,127 to 35,155 and 14 written each time, as at the same effort
    Haiku 5.5   low → high, high → low   cache read 34,522 to 34,598 and 63 written each time, as at the same effort

Measured with one interactive conversation per model, two low turns first as the control:

    Opus 5.6    low → high, high → max, max → low   cache read 99,971 to 100,033 and 31 written each time, as at the same effort
    Sonnet 5.6  low → high, high → max, max → low   cache read 100,350 to 100,421 and 31 to 40 written, as at the same effort
    Sonnet 5    low → high, high → max              cache read 0, about 108,900 tokens written again each time

In the live check a greeting was rated `low` and a design question `max`. The `max` turn read the cache the `low` turn had written (74,079 tokens), and the next turn, back at `low`, read 91,755.

## Command

    /effort-auto                      on or off, and the allowed levels
    /effort-auto on | off             on by default
    /effort-auto levels               the allowed levels
    /effort-auto levels <level ...>   allow only these, in any order: levels low medium max
    /effort-auto levels all           allow every level, the default

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install effort-auto@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, command.run{command=effort-auto}, prompt.submit, turn.step, agent.spawn, turn.complete
    ❯ ./register.ts calls: $.command.register, $.model.complete (via rate), $.session.model, $.sidebar.clear (via dropLine), $.sidebar.set (via sayFailed, toPerson), $.store.get (via readSettings), $.store.set (via setLevels, switchTo), $.ui.log (via sayFailed, toPerson)

Reach L3: one model request per rated prompt.

    1. Reads:    the text of each prompt you type, the session's model, and the model and effort of each model request, a subagent's too
    2. Runs:     nothing
    3. Sends:    each prompt it rates to haiku, of a prompt over 4,000 characters the first and the last 2,000, through Claude Code's own API connection
    4. Persists: in $.store, the on/off setting and the allowed levels; the turn's level and each subagent's live in memory until the turn or the subagent ends, the last rated level until the conversation ends
    5. Hostile input: the prompt reaches haiku inside a <request> block; only one of the five level words or "same" is taken from the answer, and a "named" answer only when the prompt holds that word, so a reply that says anything else changes nothing

## Limits

- The rating costs one haiku request per rated prompt and delays the turn by about 0.7 seconds. Measured with the mod's own request on Haiku 5.5, 155 calls: 0.50 to 1.36 seconds, half of them within 0.69 and 152 of them under one second; a short prompt took 548 input tokens and 3 output tokens, and a 6,000-character prompt of one-letter words, cut to 4,000 characters, 2,549 input tokens; no cache was read or written. At Haiku 5.5's $0.10 per million input tokens and $0.50 per million output tokens, that is about $0.00006 for a short prompt, so about $0.06 for 1,000 short prompts, and about $0.00026 for that cut prompt. An answer that holds haiku's reasons took 76 to 114 output tokens, about $0.00005 more. On a Claude subscription the request counts toward your usage limits instead.
- Haiku judges from the prompt alone, not from the conversation. "tamam" and "lgtm" can agree to a plan or only close a subject, and haiku rated them `low` 6 of 6 times. A short prompt that names the next work without saying what it is, such as "sonraki adıma geç" or "aynı hatayı diğer dosyada da düzelt", got `same` 6 of 6 times, so it runs at the last rated level too.
- The last rated turn counts, whatever it was: "go on" after a "thanks" that was rated `low` runs at `low`.
- A reload of the mod during a session forgets the last rated level, so a "go on" right after it runs at the session's effort.
- Of a prompt over 4,000 characters haiku does not see the middle, so a request that stands only there does not count. Measured with three prompts of about 7,300 characters whose request came last, three runs each: "bunu max ile çöz" after a log got `max` 3 of 3 times, and never when haiku read the first 4,000 characters instead.
- A skill whose own effort equals the session's cannot be told apart from one without an effort of its own, so the turn keeps its level.
- A level named by another word ("yüksek", "maximum", "extra high") is rated like any other prompt, and a rating outside the allowed levels moves into them.
- The word check cannot tell a level word used in another sense from a named level; haiku makes that call. With the whole scale it rated two such prompts 6 of 6 times.
- A subagent whose own effort equals the session's cannot be told apart from one without an effort of its own, so it runs at the turn's level.
- A `max` turn thinks much longer and costs more. In the live check a five-point design summary took 7 minutes and 42,683 output tokens.
- The cache check goes by the model name alone. On Amazon Bedrock, Google Cloud, a Claude apps gateway, or with `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`, the Claude Code docs say an effort change still rewrites the cache on every model.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
