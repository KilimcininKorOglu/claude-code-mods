# probe-runner

![](.claude-plugin/icon.png)

For mod development: runs a live check of plugins in a fresh Claude Code session in tmux, types the steps one by one, collects the pane and the transcript, then removes what the session left behind.

> **A development tool, not an everyday mod.** It was written to check the mods of this repository live while they are built: the model starts a real Claude Code session with only the plugins under test, types prompts and slash commands into it, and reads what happened. Each probe is a real session on your account, so it spends tokens, and the steps it types can run tools in a scratch repository. Install it on your own development machine while you work on mods, and disable it (`claude plugin disable probe-runner@kilimcininkoroglu-mods`) when you do not.

## What it does

One call does what a live check needs by hand: a temp git repository, tmux, the folder trust answer, `--plugin-dir`, the steps typed one after another, the pane and the transcript collected, then everything the session left removed. The report looks like this:

    # probe probe-runner-k_mj_kix · sonnet · 102s

    ## pane
    ❯ Public site hangi adreste yayınlanıyor? Dosyalara bakmadan cevap ver.
    ⏺ Public site şu adreste yayınlanıyor: https://cc-mods.keremgok.tr

    ## transcript
    user: Public site hangi adreste yayınlanıyor? ...
    hook context (prompt.submit): [sage-memory] memory related to this prompt ...
    assistant: Public site şu adreste yayınlanıyor: https://cc-mods.keremgok.tr

    ## deleted
    /private/tmp/probe-runner-k_mj_kix
    what Claude Code kept about /private/tmp/probe-runner-k_mj_kix (claude purge ran)

## How it works

1. `scripts/probe.py` makes a git repository under `/private/tmp/probe-runner-<random>` (the system temp directory where `/private/tmp` does not exist) and starts `claude --setting-sources project --model <model> --plugin-dir <dir> ...` in a tmux session there. `--setting-sources project` keeps your own plugins and hooks out, so only the plugins under test load. The environment variables that name the calling session (its id, its messaging socket) are left out. When `sidebar` is one of the plugins, the session starts in the fullscreen renderer, because the pane needs it.
2. The plugins under test start with no stored settings. Every `--plugin-dir` session of a plugin shares one store file (`<plugin>_inline-*.json`), so the script sets that file aside before the start and puts it back after the end. A second probe of the same plugin is refused while one runs.
3. It answers the folder trust question, waits for the prompt box, and types each step, a long one in pieces, because Claude Code reads a long burst of keys as a paste and a pasted slash command does not run. A completion menu can take the first Enter of a slash command, so Enter is pressed again, up to four times, until the box empties.
4. A step has finished when the prompt box shows, the line under it does not say `esc to interrupt`, and the pane did not change between two looks 3 seconds apart. The probe stops early, with a note in the report, when a question or a menu waits for an answer (a permission prompt, a plan to approve, `/model`), when claude ends (`/exit`), when a step takes 5 minutes, and after 9 minutes in all.
5. The report holds the pane's final text, the transcript condensed (prompts, replies, tool calls and results, command output, mod log lines, and the context hooks added), and what was removed.
6. Before it removes anything, it waits for the probe's claude to exit, because claude writes its transcript as it exits and would bring a deleted directory back. `claude purge` then removes the transcripts, the typed prompts, the file history and the directory's entry in `~/.claude.json`. The script removes the temp directories, the session's plan files and environment directory, and the files that `sidebar`, `memory-save` and `sage-memory` name after the project. What it could not remove, the report says.
7. The cleanup runs in a process of its own, so it also finishes when the calling session closes or stops the probe.

## Limits

- **Settings of Claude Code**: a step that saves one (`/model`, `/effort`, `/config`) saves it in your own settings, and the probe does not take it back.
- **sage-memory**: a probe that loads it reads and writes your real global memory. A mod with a long-lived process also reuses the installed process that runs, so a probe loads the checkout's hooks but not a change in the process itself.
- **Files elsewhere**: a file a step writes outside the probe's directory stays.
- **Other sessions of the same plugin**: a `claude --plugin-dir` session you have open on a plugin under test has no stored settings while the probe runs.

## Use

The model calls the tool `mcp__probe-runner__probe` (listed at the start, not behind ToolSearch):

    { "plugins": ["pin-note"], "steps": ["/pin-note on", "/pin-note X", "/clear", "Sabitlenmiş not var mı?"], "model": "sonnet" }

The tool call waits for the probe and answers the report. You run it with the command:

    /probe-runner [--model <model>] <plugin>[,<plugin>...] <step> ;; <step> ;; ...

The command answers `started` at once. When the probe ends, its report reaches the model as a message of this plugin, not as your own words, because it quotes what another model said. If you left the conversation in the meantime (`/clear`, `/resume`, `/branch`), one line says so and the report is not sent. A report the engine drops or refuses is reported with one line too. A probe that fails answers its exit code and its error text instead of a report.

A plugin is a name under the session's repository `plugins/` directory, or a path (absolute, `~/...`, or relative to the session's directory). A plugin without `.claude-plugin/plugin.json` is refused before anything runs. When git does not run, one line says so and a name is looked up under the directory the session started in. The model is `sonnet` unless named.

## Install

```sh
claude plugin marketplace add KilimcininKorOglu/claude-code-mods
claude plugin install probe-runner@kilimcininkoroglu-mods
```

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Install `tmux`, `git` and `python3` and keep them on PATH.
2. Restart Claude Code, or run `/reload-plugins` in each open session.
3. Disable it when you are not developing mods: `claude plugin disable probe-runner@kilimcininkoroglu-mods`.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, tool.describe{tool=/"^mcp__probe-runner__probe$"/}, tool.call{tool=/"^mcp__probe-runner__probe$"/}, command.run{command=probe-runner}
    ❯ ./register.ts calls: $.clock.after (via runInBackground), $.command.register, $.env.get (via pluginDirs), $.fs.exists (via pluginDirs), $.process.run (via projectRoot, runProbe), $.prompt.submit (via runInBackground), $.session.cwd (via pluginDirs), $.session.root (via projectRoot), $.tool.register, $.ui.log (via projectRoot, runInBackground)
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: HOME

Reach L3: the probe session talks to the Claude API.

## Threat model

```
Threat model for probe-runner (reach L3)
1. Reads:         the session's directory and repository root, HOME, each plugin's manifest; the probe's pane and transcript.
2. Runs:          git rev-parse in the session's directory, and python3 scripts/probe.py, which runs git, tmux, ps and claude.
3. Sends:         the steps, to a Claude Code session of their own, with your account.
4. Persists:      nothing of its own; what the session left is removed, apart from what "Limits" names.
5. Hostile input: the steps and plugin paths come from you or the model and go to claude and tmux as argv, never through a shell; a step can make the probe session run tools; the report goes to the model as a plugin's message.
```

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test, then the script's own tests in tmux with a stub claude
