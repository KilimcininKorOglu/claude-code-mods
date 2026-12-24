# context-restore

![](.claude-plugin/icon.png)

You fix a skill, a command or a rules file in the middle of a session, and the model keeps following the old text. Claude Code notices a changed skill or command only a few seconds after the write, and it tells the model about the first change of a rules file but not about the next ones. This mod compares each file with what the model was given and makes sure the model gets the current text.

## What it does

Measured on Claude Code:

- The engine loads a changed skill or command file again by itself, a few seconds after the write. A call made before that gets the old text.
- A skill that compaction cut is sent whole again by the engine itself when it is called again, typed or through the Skill tool. The mod does nothing in that case.
- When a rules file or the global `~/.claude/CLAUDE.md` changes, the engine tells the model once, with the next prompt: the changed lines and a few lines around them. A second change of the same file does not reach the model, and the model keeps following the version before it. A `/clear` and a compaction send the files again, and a resume sends the ones that changed. A `/branch` sends none of them. A rules file with `paths:` in its frontmatter is not among the files sent then; after a compaction or a resume it comes again once the model reads a file it is for.
- A skill's other files (`subcommands/*.md`, `references/*.md`) never enter the engine's copy; the model reads them with the Read tool. A copy it read earlier in the session stays in the context after the file changed.

So the mod does three things:

1. At each call of a skill or command (typed as `/name`, called through the Skill tool, or preloaded into a subagent), it reads the file the engine names for that call. A built-in command has no file.
   - The comparison uses the engine's own text of the call, before any plugin beneath this mod added to it. A plugin that adds text to a skill (git-commit adds the repository state, slash-chain a note) therefore never makes an unchanged file look changed.
   - The file is compared as a template: its frontmatter is left out, every part has to match word for word, and each placeholder matches any text. The placeholders are `$ARGUMENTS`, `$ARGUMENTS[0]`, `$0`, a named argument such as `$issue`, `${...}`, `` !`...` `` and a ` ```! ` block. The arguments the engine added after the text (`ARGUMENTS: ...`) are left out too.
   - When the file changed, the call's text stays as it came, with the arguments and what other plugins added, and the file's current text follows it. A note says that this text replaces the instructions of the skill or command above and that the arguments and the rest added above still apply. The model gets it also on a Skill tool call.
   - A skill or command that is not called again is not sent again.
2. It records every rules file the session loads (a path with `/rules/` in it counts), also one with `paths:` in its frontmatter, which the engine loads once the model reads a file it is for. It also records the global `CLAUDE.md` and every file it links with `@`: each file under `~/.claude`, or under `CLAUDE_CONFIG_DIR` when it is set. Only a markdown file with no `..` in its path counts, because the text of a file can hold a line that looks like the header the engine puts in front of each file. A project's `CLAUDE.md`, the files it links and the instructions a subagent gets do not count. With each prompt you send, a rules file whose text changed since the session read it reaches the model as a note only the model reads: the file, and its current text, which replaces the earlier one. A file written again with the same text sends nothing, and each change is sent once. A change made before a resume or a compaction is left to the engine, which sends it itself. A change made before a `/branch`, and one of a file with `paths:` made before a compaction, still comes from the mod.
3. It records every file the main loop's Read tool read, with its last write time. When the model changes such a file itself with Edit or Write, that is not counted as a change. A subagent's reads live in its own context, so they are not recorded. At each call of a skill, the files of that skill's directory that the model read and that were written since reach the model as one line at the end of the call's text, naming them and asking the model to read them again; their text is not sent. The line comes at every call until the model reads the file again. Measured with a skill whose text asks to read its `sub/a.md` at every call: the model read the changed file again both with the line and without it, so the line matters for a skill that does not ask for a fresh read at every call.

You see one line per event in the [sidebar](../sidebar) stream, or in the transcript while the sidebar is closed. The first part is faint and the file names are in the default colour; for a file the model has to read again the names are yellow:

    context-restore: changed on disk, the call got the current text: commit
    context-restore: changed on disk, the new text went to the model: context7.md
    context-restore: changed on disk since the model read it, the call asks to read again: subcommands/ssrf.md (bug-report)

When a step of the mod's own fails, for example when a rules file cannot be read, one line names it: a yellow entry in the sidebar while it is open, else in the transcript. Each step writes its line once until that step fails another way.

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

    ❯ ./register.ts hooks: session.start, command.run{command=context-restore}, skill.prompt, tool.call{tool=Read}, tool.call{tool=Edit}, tool.call{tool=Write}, prompt.attachment{type=/"^(?:instructions|nested_memory)$"/}, prompt.submit, classic.SessionStart
    ❯ ./register.ts calls: $.command.register, $.env.get (via readConfig), $.fs.exists (via mtimeOf, withFileText), $.fs.read (via changedRule, recordRule, withFileText), $.fs.stat (via mtimeOf), $.sidebar.set (via toStream), $.store.get (via runCommand, settingOf), $.store.set (via setEnabled), $.ui.log (via toStream)
    ❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, HOME

Reach L1: it reads files.

    1. Reads:    the file of each skill and command the session calls; the rules files, the global CLAUDE.md and the files it links that the session read, and their last write time; the last write time of each file the model reads with the Read tool
    2. Runs:     nothing
    3. Sends:    to the model, the current text of a called skill or command whose file changed, and the whole text of a read rules file, of the global CLAUDE.md or of a file it links that changed on disk; the names of a called skill's files that changed since the model read them
    4. Persists: in $.store, the on/off setting; the rules and read records live in memory and end with the session
    5. Hostile input: every text sent is a file the session itself uses; a skill or rules file that holds hostile text reaches the model through the engine as well; a line in a file's text that forges a `Contents of <path>` header names no file with `..` in its path and no file that is not markdown

## Limits

- A placeholder matches any text, so a change inside one (another command in `` !`...` ``) goes unnoticed until the engine loads the file again. A change that only removes text next to a placeholder, from `Old $ARGUMENTS` to `$ARGUMENTS`, goes unnoticed the same way.
- A changed file's current text comes after the old text, so the call carries both. A file with placeholders gets them not filled in.
- A changed rules file reaches the model with your next prompt, not at the moment it is written. The engine tells the model about the first change as well, so the changed lines of that one arrive twice.
- After a resume, a rules file with `paths:` is watched again only once the engine loads it again, so a change made before that does not reach the model.
- `/reload-plugins` makes the engine send the instruction files again with their new text, and the reloaded module takes that as its starting text. After an edit followed by a reload the mod therefore sends nothing, because the engine already did.
- A project's CLAUDE.md is not watched, only the global one and the files under `~/.claude` it links. A file the global CLAUDE.md links from outside `~/.claude`, or links after the session started, is not watched.
- The global CLAUDE.md goes to the model whole at every change, about 5k tokens for a 21 KB file.
- A skill file the model changed with a Bash command counts as changed, because the mod sees only Read, Edit and Write.
- A changed skill file the model read is named only at the skill's next call, not between calls. `skill.prompt` does not say which loop called the skill, so a skill preloaded into a subagent can get the line for a file only the main loop read.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
