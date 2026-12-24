# memory-save

![](.claude-plugin/icon.png)

A memory kept by a Stop hook blocks the turn's end, makes the model Read and Edit `MEMORY.md` in front of you, and costs an extra turn every time. This mod keeps a per-project `MEMORY.md` up to date without blocking the stop, and loads it into the session. After every main-loop turn it asks a tool-less fork of the session what the project must remember, and writes the answer itself. The main conversation never sees a memory edit: no blocked stop, no Read or Edit of `MEMORY.md`, no extra turn.

## What it does

### Loads the memory

At startup, resume, `/clear` and compaction, the `classic.SessionStart` hook adds one context block:

    [PROJECT MEMORY: <project>]
    Answer in the language of the user's own messages, in every reply and every progress line, also at the end of a long turn whose context (tool output, docs, this memory) is in another language. Keep technical terms and identifiers as they are.

    <the whole MEMORY.md>

    Topic files in ~/.cli-tweaks/memory/<project>: history.md

The language line is there because long turns whose context was mostly English ended with English replies to prompts in another language (measured). The topic line is present only when topic files exist. A project without `MEMORY.md` gets no block. The block holds no instruction to write the file, because the mod writes it. The memory is not repeated between these events, so it does not grow the context turn by turn.

### Saves the memory

After every main-loop turn that ended with an answer or an interruption, and that gave the fork something to read (see the next section):

1. It reads `~/.cli-tweaks/memory/<project>/MEMORY.md`, when the file exists.
2. It sends one message to `$.model.fork`. The fork sees the whole session transcript and shares its prompt cache, but it has no tools. The message carries the current file, the writing rules and the reply format. The writing rules, the template and the MIGRATION, OFFLOAD and BULLET SPLIT notes are the texts of the classic memory-save Stop hook, word for word; only the parts about stopping are left out, because the fork does not stop. The OFFLOAD note has one sentence more: it tells the fork not to move a `## CRITICAL RULES` bullet out.
3. The fork answers with JSON: bullets to add, remove or replace, and text to append to topic files such as `history.md`.
4. The mod applies the answer, checks the result and writes the files. Each file is written under a temporary name beside it and then renamed, so a write that fails leaves the old file whole. A file that is a link is written through its link.

The save runs in the background. The next prompt is not held while the fork runs. One save runs at a time; a turn that ends during a save asks for one more save after it.

### Skips a turn with nothing new

A turn is saved when you sent a prompt since the last save, or when a main-loop tool ran in it. Your prompt is one that comes from the terminal, Remote Control, an app that drives the session, or Slack; one that another plugin stopped does not count. A turn that a plugin prompt (a `task-poke` continue prompt, for example) or a background task's notification started, and in which the model only answered in words, is not saved and shows nothing. A subagent's tools do not count, because a background agent keeps running while the main loop only waits. Nothing is lost: the fork reads the whole conversation, so the next save sees the skipped turn too. The one case it does not cover is a session that closes right after such a turn.

Measured before this check: a session that waited for two background agents got three continue prompts in a row, answered each with one sentence, and ran a save for each; one of those saves moved five bullets out of MEMORY.md.

The project name is the primary repository name, also inside a git worktree, else the git top level (a submodule has its own name), else the directory the session started in. Git is asked from that directory, so a Bash `cd` and a reload after it do not change the name. When git gives no answer in 10 seconds, the mod guesses no name: it loads and saves nothing, shows the error, and asks git again at the next load or save.

## What it shows

**A `MEMORY.md` section in the [sidebar](../sidebar)** while a save runs, and after it. The section stays for the session and is rewritten at each save:

    MEMORY.md
    topic: history · 14:32
    topic files only; appended to history.md

The first line is the save's state, for example `saving… · 14:31`, `+2 -1 · 14:32`, `+3 -1 ~3 topic: history · 14:32`, `no change · 14:32`, `+2 1 refused · 14:32` or `error: reply has no JSON object · 14:32`. It is coloured part by part: what a save wrote (`+2 -1 ~3 topic: …`) green, each `N skipped`, `N refused` and `N rule(s) retired` yellow, the `error:` front red with the message in the default colour, `saving…` and `no change` faint, and the clock faint. The second, faint line is the last event line (below), without the `MEMORY.md:` front. The state says where the save stands, the second line says what it did.

With the sidebar closed, or without that mod installed, the state goes to the transcript instead, and only when it changed. A `no change` or an `error:` state is written once, and again when a later save ends in another state. The first save after `/clear`, a resume or a fork writes its state again; a compaction keeps the same transcript, so it does not. `saving…` writes no line, and neither does a save that writes its own event line, because that line already says what the save did:

    memory-save: no change · 14:32
    memory-save: error: the fork got an API error, 529 (overloaded) · 14:40

**One event line** when a save changed a file, skipped or refused something, or could not read the reply. It goes to the sidebar's stream, and to the transcript while the sidebar does not take it. The line is not sent to the model:

    memory-save: MEMORY.md: 2 added, 1 removed; appended to history.md

## The file format

`MEMORY.md` has exactly these sections, in this order: `## CRITICAL RULES`, `## Architecture & Config Facts`, `## Active Warnings`, `## Topic Files`. A new file starts from this skeleton.

The template is never broken. At every load (startup, resume, `/clear`, compaction) and before every save, a file without exactly these four sections in this order is put into the template by the mod itself, without the fork: the sections go in order, a repeated section is merged into one, a missing section is added as `- None yet.`, and every other `## ` section moves to the end of `## Architecture & Config Facts` under a `### Unsorted: <heading>` line. No line is dropped. The next save tells the fork to move each unsorted bullet to the section it belongs in, or history to a topic file, and to remove the `### Unsorted:` line once it is empty. The old file is kept as `MEMORY.pre-migration.md` next to it (a later repair replaces that copy), and one event line says so:

    memory-save: MEMORY.md: put into the four sections (old copy: MEMORY.pre-migration.md)

A save whose result is not in the template is never written.

## What is checked before a write

- The reply is one JSON object that names `ops` or `topics`. A reply the parser cannot read, one cut short included, is left to the next turn: nothing is written, the reply is kept as evidence, one event line says so, and the state is cleared. An op or a topic of another shape is refused alone, the rest of the reply is written, the state counts it (`+2 1 refused`), the event line names it, and the next save tells the fork what it refused. One bad op no longer loses the whole save.
- A new bullet is one line. An `add` or `replace` whose text holds a hidden line break or another control character is refused alone; a tab is allowed.
- An `add` names a heading the file already has: one of the four sections, or a `### ` subheading of it, whatever its case. A bullet goes at the end of that heading's own block, so an add to a section lands before its first subheading. An add whose heading the file lacks is refused alone.
- A removed or replaced line exists in the file exactly, or it differs only by a leading list marker from exactly one line. The fork writes every entry as a bullet, also one that stands in the file as a plain paragraph line. A remove or replace whose line the file does not have is skipped, and the other ops are written: the state counts it (`+1 1 skipped`), the event line names it, and the next save tells the fork to copy such a line exactly, with its markup. A misquoted line (the fork added `**` around one, for example) used to stop the whole save.
- A topic file name is lowercase, ends in `.md`, has no directory part, is at most 100 characters long, and is neither `memory.md` nor the name of the old copy (`memory.pre-migration.md`).
- The result has the four sections in order, fewer than 200 lines and fewer than 50000 characters. A file that is already at or over a cap (one written before these checks, for example) is the exception: a save that makes it smaller in both measures is written, so the file comes back under the caps in steps instead of every save failing. A result over a cap is not lost either: the adds are dropped, the rest is written, topic appends included, and the dropped part is counted as refused. An add of a bullet that the same reply removes stays, because it only moves the bullet to another section. A remove or replace that would take the title or one of the four `## ` section lines is refused alone, so the template cannot break; a `### ` subheading may still go.
- From 160 lines or 42000 characters the fork is told how many lines and characters this save must remove. Over a cap the note becomes a shrink-only save: add no new bullet, only move entries to a topic file.
- A save that runs under that note does not remove a `## CRITICAL RULES` bullet. Such a remove is refused alone, and the fork is told to shorten the bullet with a replace op instead. A save below 160 lines and 42000 characters may remove a CRITICAL RULES bullet, because the fork removes it there only when the conversation shows the rule no longer holds. The removed bullet goes to `history.md` under `## Retired CRITICAL RULES`, the event line names it (`retired from CRITICAL RULES, kept in history.md: ...`), and the state turns yellow (`1 rule(s) retired`), so you can put back a rule the fork removed by mistake. Measured before this check: a project at 160 lines lost a rule the user had chosen, because the offload note made the fork pick entries to move out.
- No new bullet is longer than 600 characters. An `add` or `replace` whose bullet is longer is refused alone: the other ops are written, the state counts it (`+1 1 refused`), the event line names it, and the next save tells the fork to split such a bullet or move its detail to a topic file.
- `MEMORY.md` did not change while the fork ran.

A save that cannot go on shows an error as the state: the fork gave no text to read (an API error with its status and kind, a reply with no text, or a cut call), `MEMORY.md` changed while the fork ran, git gave no answer, or a file could not be read or written.

The reply's JSON object is read from the last `}` back to the first `{` that opens an object of named fields and parses. A reply that writes a sentence before the JSON is still read, also one whose sentence holds braces of its own, for example a `{ tool: 'Edit' }` matcher.

A reply that is not a JSON object of that shape is written to `memory-save.failed-reply.txt` in the memory directory, and one event line names its cause and its output tokens:

    memory-save: MEMORY.md: this turn's reply was not read (reply is not valid JSON (JSON Parse error: Expected '}')); 1840 output tokens, kept in memory-save.failed-reply.txt

Each such reply replaces the file, so it holds the last one. Read it to see whether the reply was cut short or held broken JSON. The fork reply's stop reason is not available to a mod, so the mod cannot tell the two apart itself.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install memory-save@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

Load it from a local checkout for one session:

    claude --plugin-dir plugins/memory-save

## After installing

1. Remove every other hook, `CLAUDE.md` line or skill that tells the model to edit `MEMORY.md`. The mod writes the file, and a model edit while the fork runs makes that save stop with an error.
2. To keep a memory file you already have, copy it to `~/.cli-tweaks/memory/<project>/MEMORY.md`. At the next load the mod puts it into the four sections and keeps the old copy as `MEMORY.pre-migration.md`. A project without the file gets one after its first save; the mod creates the directory.
3. Restart Claude Code. The memory loads at startup, resume, `/clear` and compaction.

The mod has no command. To stop the saves, disable it: `claude plugin disable memory-save@kilimcininkoroglu-mods`.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: classic.SessionStart, prompt.submit, tool.call, turn.complete
    ❯ ./register.ts calls: $.clock.after (via later), $.clock.now (via report), $.env.get (via locate), $.fs.exists (via readFile, writeWhole), $.fs.list (via memoryContext), $.fs.read (via readFile), $.fs.remove (via writeWhole), $.fs.rename (via writeWhole), $.fs.stat (via writeWhole), $.fs.write (via writeWhole), $.model.fork (via ask), $.process.run (via git), $.session.root (via locate), $.sidebar.clear (via clearReport), $.sidebar.set (via report, toStream), $.ui.log (via ask, logChange, logEvent, sayFailed)
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: HOME

Reach L2, writes files, runs git and drives Claude.

    1. Reads:    HOME; MEMORY.md, its topic files and the directory listing under ~/.cli-tweaks/memory/<project>/; the session transcript, through the fork; the origin of each prompt and whether a main-loop tool ran, never the prompt text or a tool input
    2. Runs:     git rev-parse, once or twice per session, to name the project; one tool-less $.model.fork per save
    3. Sends:    MEMORY.md as session context at startup, resume, /clear and compaction; the fork message (the writing rules and the current MEMORY.md) to the session's own API client, on top of the session's transcript
    4. Persists: MEMORY.md, MEMORY.pre-migration.md, topic files and the last unreadable fork reply (memory-save.failed-reply.txt) under ~/.cli-tweaks/memory/<project>/
    5. Hostile input: the fork's reply is untrusted text; only the documented JSON shape is applied, topic file names are checked, and the result must pass every check before a write

## Limits

- The fork has no tools. It knows only the transcript and the current file.
- A mod loaded in the middle of a session (`/reload-plugins`, an enable) loads the memory at the next `/clear`, compaction or session.
- Every save costs one fork: the transcript as cache reads, the current file and the rules as input, and the answer as output.
- A save that fails is not retried. The next turn saves again.
- A fork can come back without text: on an API error, or cut by an abort. The state then names the reason.
- A `claude -p` run with one prompt loads the memory but saves nothing, because it ends before the fork can start.
- A prompt you send while a turn still runs can cost one spare save, because the mod cannot see whether it joined that turn or starts its own.
- The memory is found by the project's name alone. Two repositories with one name share one memory.
- A line that starts with `## ` is read as a section, also inside a code block.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
