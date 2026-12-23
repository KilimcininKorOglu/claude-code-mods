# self-command

![](.claude-plugin/icon.png)

For mod development: lets the model run a slash command in its own session, such as `/reload-plugins` after a plugin update, and read the output as the next prompt.

> **A development tool, not an everyday mod.** It was written to build and test the mods of this repository: the model updates a mod, runs `/reload-plugins` itself and checks the result in the same turn chain. It gives the model every slash command of the session (except those listed below), with your permissions, so a prompt injection that reaches the model can run a command that deletes or sends data. Install it on your own development machine while you work on mods, and disable it (`claude plugin disable self-command@kilimcininkoroglu-mods`) when you do not.

## What it does

- The model calls `mcp__self-command__run` with `command` (the name without its slash) and `args`. A leading slash is dropped, and a name written with its arguments (`sage-memory triage`) is split at the first space: what follows goes in front of `args`. The tool is listed at the start, not behind ToolSearch.
- Typical calls: `reload-plugins` after `claude plugin update`, `sage-memory triage`, or a mod's own command whose output the model must read to go on.
- The model reads the command's output as the next prompt:

      The command /reload-plugins, which you ran with the self-command tool, ran. Its output:
      Reloaded: 58 plugins · 8 skills · 6 agents · 0 hooks · 1 plugin MCP server · 6 plugin LSP servers

  Most of Claude Code's own commands hand a plugin no text and print into the conversation, where the model reads it; the report then says so. A command that fails reports `did not run:` with the engine's error instead.
- Refused at once:
  - a name the session does not list (an alias too),
  - `/clear`, `/exit`, `/quit`, `/logout`, `/login`, `/resume` and `/rewind`, which clear, end or swap the session,
  - `/model` without a model name, because it opens a picker that waits for a person,
  - a call from a subagent, because the command runs after the main loop's turn and its output goes there.
- When you stop the turn with Escape, the commands it queued do not run. One line names them, and the model reads it with the next prompt.
- A `/clear`, a resume and a branch drop the commands the conversation before them queued. A command that ends after its conversation hands its output to nobody, and one line says so.
- `/model <name>` switches the model without the "Switch model?" screen, which nobody is there to answer. The switch is saved as your default for new sessions, as when you type it.

## How it works

1. The engine runs a plugin's command only once the session is idle, and refuses one from a hook the turn waits on. So the tool queues the command and answers at once: `queued: /reload-plugins runs once this turn ends ... do not report its outcome before that output arrives`. The tool text tells the model to call it as the last step of a turn.
2. The engine ties a timer to the hook that set it, and refuses a command from a timer a `tool.call` hook set. So the main loop's `turn.complete` hook sets a `$.clock.after(0)` timer, which runs the queued commands with `$.command.run`, in order and one at a time. A subagent's `turn.complete` runs nothing. A Stop hook that keeps the turn going, `/goal` among them, keeps the commands waiting too. A command that opens a panel, such as `/help`, ends when you close the panel, and the ones behind it wait until then.
3. The mod hands the output back with `$.prompt.submit({ text, asUser: true })`, so the model reads the text as your own words and not inside a plugin-message frame. A report the engine drops or refuses is reported with one log line, and the next queued command still runs. The report never starts with a slash, because the engine refuses a plugin prompt that does.
4. A `/model` run stops at a "Switch model?" screen, and every queued command waits behind it. A `classic.PreModelSwitch` hook answers `allow` for the switch this mod's own run asked for: the run is in progress, the source is `command` and the requested model equals the queued argument. A switch you start yourself is never touched, and a deny from a hook beneath stands.

Measured live with Sonnet 5: `/reload-plugins` ran after the turn, this mod kept its state through the reload because its own files had not changed, and the output reached the model as the next prompt. A reload that changes this mod's own files drops the pending timer, and no report follows.

## Install

```sh
claude plugin marketplace add KilimcininKorOglu/claude-code-mods
claude plugin install self-command@kilimcininkoroglu-mods
```

Claude Code loads function hooks by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code, or run `/reload-plugins` in each open session.
2. Disable it when you are not developing mods: `claude plugin disable self-command@kilimcininkoroglu-mods`.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: turn.complete, prompt.submit, classic.SessionStart, classic.PreModelSwitch, session.start, tool.describe{tool=/"^mcp__self-command__run$"/}, tool.call{tool=/"^mcp__self-command__run$"/}
    ❯ ./register.ts calls: $.clock.after (via runQueued), $.command.list, $.command.run (via runAndReport), $.prompt.submit (via send), $.tool.register, $.ui.log (via dropQueued, runAndReport, send)

Reach L2, drives Claude.

## Threat model

```
Threat model for self-command (reach L2)
1. Reads:         the session's command list.
2. Runs:          any slash command the model names, except the seven that clear, end or swap the session, with your permissions; it passes the confirmation screen of its own /model switch.
3. Sends:         nothing over the network itself; a command it runs may.
4. Persists:      nothing.
5. Hostile input: a prompt injection that reaches the model can run any allowed command, such as a plugin's own command that deletes or sends data. Keep it on a development machine, and off when you do not develop mods.
```

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
