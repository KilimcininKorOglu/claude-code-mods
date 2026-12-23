# plan-split

![](.claude-plugin/icon.png)

Runs the main loop on one model in plan mode and on another in every other mode, switched by itself, set with /plan-split and off until /plan-split on.

Plan with a model that thinks harder and write the code with another: by default plan mode runs on Fable and every other mode on Opus. You do not pick the model by hand when you enter or leave plan mode; the mod changes the model of each main-loop request to the side of the mode it runs in.

## What it does

- **Plan mode** (`plan`): each main-loop request goes to the plan model.
- **Every other mode** (`default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`): each main-loop request goes to the code model.
- **No known mode**: the request keeps the session's model. This happens only where Claude Code names no mode.
- **A subagent** keeps its own model. The mod changes main-loop requests only.

The mod asks Claude Code for the mode each time a request is about to go out, so the way the mode changed does not matter. Shift+Tab during a turn applies at the next request of that turn, also when the command that ran meanwhile failed. After you approve a plan, the next request of the same turn already runs on the code model. A rejected plan keeps plan mode.

Each change of model shows in the [sidebar](../sidebar) section `plan-split` (`plan · claude-fable-5-1[1m]`, and the two settings under it). With the sidebar closed or not installed, a change writes one transcript line:

    plan-split: plan mode: the main loop runs on claude-fable-5-1[1m]

A sidebar you open later gets the section with your next prompt.

## The planla trigger

While the mod is on, a prompt that starts with the word `planla` enters plan mode before the model reads it, so you do not rely on the model to call `EnterPlanMode`. Plan mode then ends the usual way: the plan goes to you for approval at `ExitPlanMode`, and you accept, reject or edit it there. The mod does not touch that step.

- **Matches**: `planla`, `Planla: ...`, `PLANLA ...`, after leading space. A longer word (`planlama`, `planlaş`) or a `planla` later in the text does not match.
- **Which prompts**: every prompt that starts a turn, whoever sends it: one you type, one a `prompt-deck` key sends, one that arrives on a schedule. No slash command starts plan mode, whatever its argument says.
- **`claude -p`**: such a session has no `EnterPlanMode` tool, so a prompt that starts with `planla` is dropped there. Start it with `--permission-mode plan` instead.
- **Only a new turn**: a message that arrives while a turn runs does not start plan mode.
- **Already in plan mode**: nothing happens; the mod does not enter again.
- **The note**: the prompt carries one line that tells the model plan mode is on and it must not change anything. The engine's own plan-mode note reaches the model one request later on a plain prompt, so without this line the first request would run unguarded.
- **A failed entry stops the prompt**: if `EnterPlanMode` is refused, answers with an error, or does not answer within 10 seconds, the prompt is dropped, Claude Code writes why (`Prompt dropped by a hook: plan mode could not be entered: <reason>`) and puts your text back into the input. The model never answers a planning request outside plan mode.

The first request of the turn already runs on the plan model.

## Models

A setting is a Claude Code alias (`fable`, `opus`, `sonnet`, `haiku`) or a model id (`claude-fable-5-2`). An alias reads the same way Claude Code reads it: with `ANTHROPIC_DEFAULT_FABLE_MODEL` (and the `OPUS`, `SONNET`, `HAIKU` variables) set, the alias stands for that id, `[1m]` suffix included; without the variable, the alias goes to the engine as written and answers on the newest model of that family (measured: `sonnet` answered as `claude-sonnet-5-5`). So an alias follows new model releases, and a model id stays fixed. A variable that is empty, longer than 200 characters, or holds whitespace or a control character is read as unset, so the bare alias is used; a pinned id with `:`, `@` or `/` (a Bedrock, Vertex or inference-profile id) still passes.

## Cost of a switch

A model reads only its own prompt cache. Measured: the first request after a switch wrote the whole conversation to the new model's cache (about 94,000 tokens, none read), and the request after it read the cache normally. Switching back to a model that ran earlier in the session read that model's old cache, when it was still warm. So each plan-to-code switch costs one full cache write on the code model, and a long plan conversation makes that write larger.

## Requests that stay on the session's model

`/compact` and the side requests other mods send over the conversation do not pass through this mod, so they run on the session's model (the one `/model` shows). While the main loop runs on another model, they cannot read its cache. Measured: a side request read only the shared system prompt (about 88,000 tokens) and wrote the conversation to the session model's cache.

- [cache-warm](../cache-warm) then keeps the session model's cache warm, and the cache the main loop uses gets cold. Each such ping costs money and saves nothing.
- [memory-save](../memory-save) reads the conversation with the session's model.

To avoid this, choose with `/model` the same model as the side you work in most, usually the code model. The requests of that side then share one cache.

## Command

    /plan-split               the status: on or off, both models, and the mode the main loop is in now
    /plan-split on            route by mode from the next request on
    /plan-split off           every request keeps the session's model again
    /plan-split plan <model>  the plan mode model, default fable
    /plan-split code <model>  the model of every other mode, default opus

The settings live in the store every window shares and are read at each prompt, so a change in one window applies in the others at their next prompt.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install plan-split@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Run `/plan-split on`. The mod is off after an install and changes nothing until then.
3. To use other models, run `/plan-split plan <model>` and `/plan-split code <model>`.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, command.run{command=plan-split}, prompt.submit, turn.step
    ❯ ./register.ts calls: $.clock.sleep (via enterPlanMode), $.command.register, $.env.get (via aliasEnv), $.sidebar.clear (via dropSection), $.sidebar.set (via toPerson), $.state.get (via modeNow), $.store.get (via readSettings), $.store.set (via setModel, switchTo), $.tool.call (via enterPlanMode), $.ui.log (via toPerson)

Reach L2: it changes the model of Claude's own requests and enters plan mode.

    1. Reads:    the text and command of each prompt, the engine's permission mode, the result of its own EnterPlanMode call, the model of each main-loop request, and the four ANTHROPIC_DEFAULT_*_MODEL variables
    2. Runs:     one EnterPlanMode call when a prompt starts with planla; no process
    3. Sends:    nothing of its own; it names the model each main-loop request goes to, through Claude Code's own API connection, and adds one fixed line of context to a planla prompt
    4. Persists: in $.store, the on/off setting and the two model settings
    5. Hostile input: a model setting must be an alias or a model id (letters, digits, `.`, `-`, `[`, `]`); any other text is refused. An alias env variable that is empty, over 200 characters, or holds whitespace or a control character is read as unset. A prompt starts plan mode only when its own first word is `planla` and it starts a turn; the text of a slash command, and any prompt text after the first word, never does

## Limits

- Each switch writes the whole conversation to the new model's cache once (see "Cost of a switch").
- The model named for a side must be one your account can use. A model the API refuses fails that request as any wrong model would.
- A plan model with a smaller context window than the conversation fails the request. Keep the `[1m]` suffix on both sides when the session runs with a 1M window.
- A request already on its way finishes on its model. Shift+Tab applies from the next request on.
- `/compact` and other mods' side requests run on the session's model (see "Requests that stay on the session's model").
- The planla trigger works only while the mod is on, and only at the start of a prompt that starts a turn.
- The trigger waits at most 10 seconds for `EnterPlanMode`; a slower answer counts as a failed entry.
- [effort-auto](../effort-auto) changes the effort of the same requests; both work together, and the effort applies to whichever model plan-split names.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
