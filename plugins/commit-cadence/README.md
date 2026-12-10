# commit-cadence

![](.claude-plugin/icon.png)

A long session easily ends with twenty changed files and one giant commit, where the fix, the refactor and the experiment are all mixed up. This mod looks at the working tree at the end of every turn and tells you, and the model, what is still uncommitted, so finished work gets committed as it lands instead of piling up for the end.

## What it does

1. At the end of each main-loop turn it runs `git status --porcelain=v1 -z` in the directory the session started in and reads the paths it names, staged or not. Ignored files and untracked files under the generated `.claude/` directory are left out.
2. A dirty tree is reported once per set of paths. A later turn that changed nothing stays quiet, and a new or removed path reports again, so a long stretch of edits does not repeat the same line.
3. You read the finding as one red line in the [sidebar](../sidebar) stream, or as a transcript line while the sidebar is closed:

       commit-cadence: 2 uncommitted file(s): src/app.ts, src/new.ts

   A path that holds a control character, a double quote, a backslash, a line or paragraph separator (U+2028, U+2029) or a character that turns the writing direction (U+202A to U+202E, U+2066 to U+2069) is shown the way `git status` shows it, in double quotes with C escapes (`"a\033[2Jb\nc.txt"`, `"a\342\200\250b.txt"`). A crafted file name therefore cannot start a new line in the note, a terminal sequence in the line, or a reversed run of text.
4. Your next prompt carries a note only the model reads: what is uncommitted, and that every finished and verified piece belongs in its own commit now. The note goes out once per report, so one prompt carries it and the next one does not. A prompt that fails before it reaches the model leaves the note for the next prompt.
5. When the tree is clean again, a green line closes the finding: `the working tree is clean again`. The red entries written since the tree was last clean are cleared first, so they do not come back when the pane restores its stream. `/commit-cadence off` forgets the paths but keeps the keys of the red entries, so the first clean tree after `on` still clears them and writes the green line.
6. While a finding stands, it is kept in `$.store` per repository: its paths and the keys of its red entries. A module loaded again (`/reload-plugins`, an update, a restart) picks it up at session start. It can then still clear the red entries written before it, without reporting the same paths or sending the note again. After `off`, in this window or another, only the keys stay stored, so the tree is reported again once the mod is on. Every write adds the keys the store holds at that moment, so the keys another window of the same repository stored are kept, and a clean tree closes its red entries too.
7. `/commit-cadence` measures on the spot and prints the setting and what the tree holds.

It stops nothing. You decide what is worth a commit, and the model reads the note as a reminder, not as a gate.

## Command

    /commit-cadence            the setting and what the tree holds right now (also /commit-cadence status)
    /commit-cadence on | off   on by default

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install commit-cadence@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Install the [sidebar](../sidebar) mod if you want the findings there. Without it the lines go to the transcript.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=commit-cadence}, turn.complete, prompt.submit
    ❯ ./register.ts answers its own command: command.run{command=commit-cadence}
    ❯ ./register.ts gating hook with .catch: prompt.submit
    ❯ ./register.ts calls: $.command.register, $.process.run (via readTree), $.session.root (via readStored), $.sidebar.clear (via dropEntries), $.sidebar.set (via toPerson), $.store.delete (via saveOpen), $.store.get (via mergeStoredKeys, readSettings, readStored), $.store.set (via saveOpen, setEnabled), $.ui.log (via logOnce, toPerson)

Reach L2: it runs a process.

    1. Reads:    the paths git status names in the session's own directory. It reads no file content, no prompt and no answer.
    2. Runs:     git status --porcelain=v1 -z, once per main-loop turn that ends while the mod is on, and once per /commit-cadence status
    3. Sends:    to the model, the count and the first six paths of the uncommitted files, with one sentence about committing them
    4. Persists: in $.store, the on/off setting, and per repository the open finding (the uncommitted paths and the keys of their red entries) until the tree is clean; after off, only the keys
    5. Hostile input: the only text drawn and sent is the paths git itself printed, cut to six names and a count; a path with a control character, a double quote, a backslash, a line or paragraph separator or a direction character is C-quoted as git does; a stored finding of any shape the mod never writes reads as none

## Limits

- It measures the tree, not who changed it. A file you edited by hand counts exactly like one the model edited.
- It measures the session's own directory. Another repository you work in during the same session is not read.
- Only the main loop's turn end is measured, not a subagent's.
- Ignored paths are left out, and so are untracked files under `.claude/`, because that directory is generated.
- It names files, never hunks. A file holding two unrelated changes shows up as one path.
- It commits nothing and stops nothing.
- When a step of the mod's own fails, for example when the store cannot be read, the session start, the turn end and the prompt go on as they would without the mod, and `/commit-cadence` stays registered. One line names the failed step, for example `commit-cadence: the prompt step failed, <reason>`, once per step until its failure changes. When the session start, the turn end or the prompt itself fails, its error reaches you as it came, with no line from the mod.
- When the start directory or its stored finding cannot be read, `/commit-cadence` stays registered, and no hook measures or writes until both are read: a store key is never named after an unread directory, and a finding is never written over one that was not read. One line says so, `the start directory or its stored finding was not read, <reason>; the next turn or command reads them again`, and the next turn or command reads them again. Until then the command fails.
- When the store refuses to keep a dirty tree, you get no red entry and the model gets no note, because the finding would not survive a reload. The turn end line names the failure once, and the next turn reports the same tree again. A clean tree the store refuses to forget keeps its finding, and the next turn closes it.
- `off` forgets the finding before it stores the setting. When the store refuses either write, the command fails and the mod stays on. A refused forget changes nothing, so the finding stands and the same tree is not reported again; a refused setting leaves the finding forgotten, so the next turn reports the tree again. When another window turned the mod off and the store refuses to forget the paths here, the failed step's line is written once and the next hook tries again; until then this window measures nothing and sends no note.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
