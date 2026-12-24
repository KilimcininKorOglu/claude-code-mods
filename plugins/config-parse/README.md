# config-parse

![](.claude-plugin/icon.png)

A missing comma in `package.json` or a bad indent in a YAML file costs nothing at the moment it is made; you find out at the next build, or when a service refuses to start, often far from the edit that caused it. This mod parses every JSON, YAML, TOML or `.env` file right after an Edit or Write touches it, and tells the model about a parse error on the spot.

## What it does

1. After each Edit or Write the engine ran, it looks at the path. A `.json`, `.jsonc`, `.yml`, `.yaml`, `.toml`, `.env` or `.env.<name>` file is parsed; every other file is left alone. Files their own tool reads as JSON with comments may hold `//` and `/* */` comments and trailing commas: `.jsonc`, `tsconfig.json`, `tsconfig.*.json`, `tsconfig-*.json` and the same names with `jsconfig`, `devcontainer.json`, `babel.config.json`, `.babelrc.json`, `.eslintrc.json`, `typedoc.json`, names that end in `language-configuration.json`, `icon-theme.json` or `color-theme.json`, and every `.json` file directly in `.vscode/`. A trailing comma in `.eslintrc.json` is still a finding, because ESLint refuses it. Every other JSON file is parsed strictly. A file under the `templates/` directory of a Helm chart (a `Chart.yaml` stands beside that directory) is not parsed, because it is no YAML until Helm renders it.
2. JSON is parsed by the mod itself. A `.env` file is read line by line: a line that is not empty, not a comment, not `KEY=value` and not a bare `KEY` (an `export` in front is fine) is the finding, with its line number. A key holds letters, digits, `_`, `.` and `-`. A quoted value may run over several lines; a quote that is never closed before the file ends is the finding too. A byte order mark in front of any of these files is read past.
3. YAML and TOML are parsed by `python3` (`yaml.load_all` with a safe loader, and `tomllib.loads`), with the file path passed as one argv item. Every document of a `---` stream is read, and application tags such as `!Ref` or `!vault` are accepted, because both are valid YAML. A plain value is not converted, so `2026-13-45` is text and no error. If python or the module is missing, that kind is skipped for the session and one line tells you. When python ends before it parsed the file (it was killed, or the file could not be opened), no finding opens or closes, and you read `YAML file <path> was not checked: <reason>`.
4. A file that does not parse goes to two channels. The model gets a `context` note naming the file and the error. You get a red entry in the [sidebar](../sidebar) stream (the file first, then the error, with the position the parser names, such as `line 2` or `(line 3, column 5)`, in yellow), or a transcript line when the sidebar is closed. The file is shown relative to the git repository the session started in, or to the session's directory outside a repository. That root comes from the directory the session started in, so neither a Bash `cd` nor a hooks reload after it moves it. The file's directory is resolved to its real path first, so `/tmp/x/a.json` and `/private/tmp/x/a.json` are one file with one finding. A failed step of the mod is one yellow line in the same place. The lines of step 3 about a file that was not checked are always transcript lines.
5. When a later edit makes the same file parse again, the standing entry is cleared and a green line says so. That line goes to you only, because the model fixed the file itself. A file deleted while its finding stands closes the same way at the next measure, with `<file> is gone, and its parse error with it`. A Helm template written before its `Chart.yaml` closes once the chart is there, with `<file> is a Helm template, so it is not parsed`. A file that is there but cannot be read keeps its finding.
6. It never denies an edit. The file is written first, then read.
7. A finding the model did not close is measured again at the end of each main-loop turn, and whatever is left reaches the model as one note with your next prompt:

       config-parse: 1 file(s) still do not parse: package.json. Fix them.

   That is one note per turn, not one per prompt. A finding the turn's end could not measure (the settings could not be read) stays open, and its note still reaches the model with your next prompt. A note whose prompt another mod dropped goes with the prompt after it. A turn that ends while the mod is off owes no note. Without it the finding would be said once, at the edit, and then sit in the pane while the model forgot about it. You read nothing new, because the pane already shows the same finding.
8. In `deny` mode it also stops every `git commit`, `git push` and `git merge` while a file does not parse. Before stopping one it parses every open file again, so the command goes through by itself once the model fixed them. A commit that holds none of the broken files and a call that only asks (`--dry-run`, `-h`, `--help`) stop too. A file that lies in no git repository, such as a scratch file under `/tmp`, can be in no commit and stops none; you and the model still read its finding. There is no bypass. A `git` after a quote, a backquote or a backslash stops too (`bash -c "git commit"`, `` `git push` ``, `\git merge`), and so does a command that only names `git commit` in its text, such as `echo "git commit"`. A word that bash runs as `git commit` once it removes quotes and backslashes stops too: `git "commit"`, `g"i"t push`, `git c\ommit`, and a `commit` on the next line after a trailing backslash. `note` mode is the default and stops nothing.

In the live check a JSON file broken with a trailing comma got the note (`Property name must be a string literal`), a YAML file broken with `a: 1: 2` got the python error, and the next Write of `a: 1` closed the finding with `parses as YAML again`.

## Command

    /config-parse                 on or off, the mode, and the files that do not parse
    /config-parse on | off        on by default
    /config-parse mode note       note only; the default
    /config-parse mode deny       a commit, a push and a merge also stop while a file does not parse

`off` and `mode` work only when you run them, in the terminal or over Remote Control. A run from another plugin or an automated caller is refused, because the model can start one and the gate holds the model. The status and `on` answer every caller.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install config-parse@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Install `python3` with PyYAML for the YAML check (`python3 -m pip install pyyaml`). TOML only needs a python3 whose standard library has `tomllib`. Without them those two kinds are skipped; JSON and `.env` still work.
2. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=config-parse}, tool.call{tool=Edit}, tool.call{tool=Write}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone, isTemplate), $.fs.read (via fileText), $.fs.stat (via landedPath), $.process.run (via isCommittable, pythonCheck, shownRootOf), $.session.root (via editedFile, startSteps), $.sidebar.clear (via closeOne), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via noteSkip, toPerson)

Reach L2: it reads files and runs a process.

    1. Reads:    the path of each Edit and Write, the real path of each edited configuration file's directory, whether a Chart.yaml stands beside a templates directory on that path, the command of each Bash call, and the text of the edited JSON and .env files, and each open file again at the turn's end
    2. Runs:     python3 -c, by argv, on YAML and TOML files; and git rev-parse --show-toplevel, once at the session's start to name files against the repository root, and once in the directory of each open file before a guarded git command in deny mode
    3. Sends:    the file name and the parse error to the model, and one more note with the next prompt while a finding stands; nothing leaves the machine
    4. Persists: the on/off setting and the mode in $.store
    5. Hostile input: the path comes from the tool call and reaches python as one argv item, never through a shell; the python program is fixed text and reads sys.argv[1]; the Bash command is only matched against git commit, push and merge, and never run by the mod

## Limits

- The check runs after the write, so a broken file exists until the next edit fixes it. No edit is ever denied; in `deny` mode only a commit, a push and a merge stop.
- The `deny` mode has no bypass. When a finding cannot be fixed, you turn the gate off with `/config-parse mode note`.
- A gate that fails (an error, or its hook runs out of time) stops the command in `deny` mode with `stopped: the gate could not measure the open files (<reason>)` while a finding is open; running the command again measures again. A gate that runs out of time after it closed the last open finding lets the command run, because no finding is left to stop it for. When git does not say whether a repository holds an open file, the file counts and you read one line about it.
- While a file of a repository is broken in `deny` mode, no commit, push or merge runs, even one that does not hold the broken file or only asks git. Telling those apart means reading the command as the shell would, and braces, globs, `$X`, backquotes and backslashes each turned such a command into a real commit.
- The gate reads the command text only, so it does not see a name the shell builds while it runs (`$g commit`, `$(...)`, `eval` of built text), a script file, or a git alias (`git ci`).
- A configuration file that is itself a link keeps its own name, so an edit through the link and an edit of the file it points to are two findings.
- An open finding outlives `/clear`, a resume and a fork, because the file is still broken; a hooks reload and a new process forget it until the next edit of the file.
- A `.env` line is checked for its shape only. A wrong value or a duplicate key is not a finding, and neither is a key a shell refuses (`my-key`, `2FA`), because python-dotenv and Compose take it. A backslash escapes the next character inside double quotes only, as in the shell.
- A YAML file with a duplicate key is no finding, because PyYAML keeps the last value. A key that is itself a map or a list is one, because PyYAML cannot build it; an unquoted `{{ value }}` is read as such a key.
- A Helm template written before its `Chart.yaml` is reported to the model as broken. Only you read the later line that it is a template.
- Only a Helm chart's templates are known as templates. Another tool's template under a `.yml`, `.json` or `.toml` name, for example a Jinja file with `{% if %}`, is reported as broken.
- A finding whose python went away while it stood (PyYAML removed) stays open until python parses the file again.
- A JSON file with comments under a name the mod does not know as JSON with comments (a `.json` name outside the list in item 1) is reported as broken, because that name is read strictly.
- YAML and TOML need `python3`; on a machine without it those files are never checked.
- An edit made outside Edit and Write, for example by a Bash `sed`, is not seen.
- A git that does not run at the session's start (not installed, or cut at its time limit) leaves files shown against the session's directory, and you read `git did not run, so files are shown against <directory>: <reason>` once. A directory git names no repository for is no failure and writes no line. While the mod is off it writes no failure line at all.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
