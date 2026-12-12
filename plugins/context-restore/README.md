# context-restore

![](.claude-plugin/icon.png)

You fix a skill, a command or a rules file in the middle of a session, call it again, and the model keeps following the old text. Claude Code loads these files once and hands out that first copy for the rest of the session. This mod notices when such a file changed on disk and makes sure the model gets the current text.

## What it does

Measured on Claude Code:

- The engine loads each skill and command once and hands that copy out at every call, even after the file changed on disk. A typed `/name` sends the old text, and a Skill tool call answers `Skill /<name> is already loaded above; instructions unchanged.`
- A skill that compaction cut is sent whole again by the engine itself when it is called again, typed or through the Skill tool. The mod does nothing in that case.
- A rules file, or the global `~/.claude/CLAUDE.md`, that changes between two prompts does not reach the model until a compaction.
- A skill's other files (`subcommands/*.md`, `references/*.md`) never enter the engine's copy; the model reads them with the Read tool. A copy it read earlier in the session stays in the context after the file changed.

So the mod does three things:

1. At each call of a skill or command (typed as `/name`, called through the Skill tool, or preloaded into a subagent), it reads the file the text came from. A skill names its directory in its first line (`Base directory for this skill: <dir>`), so its file is `<dir>/SKILL.md`. A command's file is looked up: a plugin's `commands/<name>.md` for `<plugin>:<name>`, otherwise the project's or your own `commands/<name>.md`. A built-in command has no file.
   - The comparison uses the engine's own text of the call, before any plugin beneath this mod added to it. A plugin that adds text to a skill (git-commit adds the repository state, slash-chain a note) therefore never makes an unchanged file look changed.
   - A file with no placeholder is compared with the engine's text, without the arguments the engine added after it (`ARGUMENTS: ...`).
   - A file whose only placeholder is `$ARGUMENTS` is compared as a template: every other part word for word, each `$ARGUMENTS` matching any text.
   - A file with another placeholder (`$1`, `${...}`, `` !`...` ``) cannot be compared, because the engine filled it in. It counts as changed when it was written after the session started.
   - When the file changed, the call's text stays as it came, with the arguments and what other plugins added, and the file's current text follows it. A note says that this text replaces the instructions of the skill or command above and that the arguments and the rest added above still apply. The model gets it also on a Skill tool call.
   - A skill or command that is not called again is not sent again.
2. It records every rules file the `instructions` attachment carries (each starts with `Contents of <path> (`, and a path with `/rules/` in it counts), plus the global `CLAUDE.md` and every file it links with `@`: each file under `~/.claude`, or under `CLAUDE_CONFIG_DIR` when it is set. Only a markdown file with no `..` in its path counts, because the text of a file in the attachment can hold a line that looks like such a header. A project's `CLAUDE.md` and the files it links do not count. With each prompt you send, a rules file whose text changed since the session read it reaches the model as a note only the model reads: the file, and its current text, which replaces the earlier one. A file written again with the same text sends nothing, and each change is sent once.
3. It records every file the main loop's Read tool read, with its last write time. A subagent's reads live in its own context, so they are not recorded. At each call of a skill, the files of that skill's directory that the model read and that were written since reach the model as one line at the end of the call's text, naming them and asking the model to read them again; their text is not sent. The line comes at every call until the model reads the file again. Measured with a skill whose text asks to read its `sub/a.md` at every call: the model read the changed file again both with the line and without it, so the line matters for a skill that does not ask for a fresh read at every call.

You see one line per event in the [sidebar](../sidebar) stream, or in the transcript while the sidebar is closed. The first part is faint and the file names are in the default colour; for a file the model has to read again the names are yellow:

    context-restore: changed on disk, the call got the current text: commit
    context-restore: changed on disk, the new text went to the model: context7.md
    context-restore: changed on disk since the model read it, the call asks to read again: subcommands/ssrf.md (bug-report)

`/context-restore` prints the setting, how many rules files are watched, and the last event.

## Command

    /context-restore            the setting, what is watched, and the last event
    /context-restore on | off   on by default

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install context-restore@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Install the [sidebar](../sidebar) mod if you want the event lines there. Without it they go to the transcript.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=context-restore}, skill.prompt, tool.call{tool=Read}, prompt.attachment{type=instructions}, prompt.submit, classic.SessionStart
    ❯ ./register.ts calls: $.clock.now (via startTime, startTimeQuiet), $.command.register, $.env.get (via readConfig), $.fs.exists (via firstThere, mtimeOf, pluginDirs), $.fs.read (via changedRule, pluginDirs, readBody, recordRule), $.fs.stat (via mtimeOf), $.session.root (via rootDir), $.sidebar.set (via toPerson), $.store.get (via readSettings, settingOf, startEnabled), $.store.set (via setEnabled), $.ui.log (via logOnce, toPerson)
    ❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, HOME

Reach L1: it reads files.

    1. Reads:    the file of each skill and command the session calls, and its last write time; the rules files, the global CLAUDE.md and the files it links that the session read, and their last write time; the last write time of each file the model reads with the Read tool; the host's installed_plugins.json, to find a plugin's command file
    2. Runs:     nothing
    3. Sends:    to the model, the current text of a called skill or command whose file changed, and the whole text of a read rules file, of the global CLAUDE.md or of a file it links that changed on disk; the names of a called skill's files that changed since the model read them
    4. Persists: in $.store, the on/off setting; the rules and read records live in memory and end with the session
    5. Hostile input: every text sent is a file the session itself uses; a skill or rules file that holds hostile text reaches the model through the engine as well; a line in a file's text that forges a `Contents of <path> (` header names no file with `..` in its path and no file that is not markdown

## Limits

- A file with a placeholder other than `$ARGUMENTS` counts as changed by its last write time against the session's start. `/reload-plugins` keeps an unchanged module and its start time, so a plugin updated and reloaded mid-session reads as changed at every call of such a file.
- A `$ARGUMENTS` template fits loosely: a file that changed from `Old $ARGUMENTS` to `$ARGUMENTS` fits every engine text, so that change goes unnoticed.
- A changed file's current text comes after the old text, so the call carries both. A file with placeholders gets them not filled in.
- A command whose file is in neither place the mod looks (a `--plugin-dir` plugin, a command in a subdirectory of `commands/`) keeps the engine's text.
- A changed rules file reaches the model with your next prompt, not at the moment it is written. When a compaction comes between the change and the next prompt, the engine sends the file too.
- `/reload-plugins` makes the engine send the instruction files again with their new text, and the reloaded module takes that as its starting text. After an edit followed by a reload the mod therefore sends nothing, because the engine already did; it matters for an edit with no reload or restart in between.
- A project's CLAUDE.md is not watched, only the global one and the files under `~/.claude` it links. A file the global CLAUDE.md links from outside `~/.claude`, or links after the session started, is not watched.
- The global CLAUDE.md goes to the model whole at every change, about 5k tokens for a 21 KB file.
- A changed skill file the model read is named only at the skill's next call, not between calls. `skill.prompt` does not say which loop called the skill, so a skill preloaded into a subagent can get the line for a file only the main loop read.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
