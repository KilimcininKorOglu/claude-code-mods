# env-sync

![](.claude-plugin/icon.png)

The model adds `process.env.STRIPE_KEY` to the code, commits, and `.env.example` still does not mention it. The next person who clones the repository starts the app and wonders why payments fail. This mod checks each commit: after every `git commit` the model runs, it reads the lines the commit added, and adds the env variables the reference file does not list to the commit's result. The commit itself is never stopped.

## What it does

1. It watches the Bash tool. A command that runs `git commit` is checked, also `git -C <dir> commit`, with git's global options in front, or inside quotes, a backquote or a word bash builds (`bash -c "git commit"`, `g"i"t commit`): the check reads git the three ways the gate does. A `--dry-run`, a `--help` or a text that only names a commit is read too and says nothing, because `HEAD` does not move.
2. Before the command runs, it lists every directory the commit may run in: the session's directory, and each directory a `cd`, `pushd` or the commit's `git -C` in the text leads to from one already listed, taken in the order the text gives them, also inside quotes, backquotes and an `eval`. A `cd` counts only where bash reads a command name (`git add ci/cd` and `echo cd` move nothing), and each directory word is read as bash reads it (`"my dir"/sub`, `my\ dir`, `~/app`); a bare `cd` goes home. Text alone cannot tell which `cd` the shell runs or where (a subshell, `$(...)`, a heredoc, an `if` branch), so every one is followed, and the directory the shell commits in is always on the list. It records the repository and `HEAD` of each listed directory; a directory that is not there yet is read through the nearest one above it that is, so a directory the command makes inside a repository belongs to that repository. A directory that is no repository yet is no failure: the command may make it.
3. After the command it asks git about each listed directory again, also when the command failed, because a step after the commit may have failed (`git commit -m x && npm test`). In each repository whose `HEAD` moved, git's reflog names the commits the command made, and every one of them is checked: two commits of one command, and commits in two repositories. A checkout, a pull or a clone alone makes no commit. In a repository that keeps no reflog, the commit `HEAD` moved to is checked. Each changed file is checked against the nearest reference file: the one in its own directory, else in the nearest directory above it, up to the repository root. In one directory the first of these names counts: `.env.example`, `.env.sample`, `.env.dist`, `.env.template`, `.env.local.example`. A monorepo package with a reference file of its own is checked against that file alone, so a variable that only the root file lists counts as missing there. A file with no reference file up to the root is not checked.
4. It reads the added lines with `git show`, whatever your diff and log settings are, and looks for these env reads:

   | Language               | Reads                                                                                                                                    |
   |------------------------|------------------------------------------------------------------------------------------------------------------------------------------|
   | JavaScript, TypeScript | `process.env.X`, `process.env['X']`, `const { X } = process.env`, the same three on `Bun.env` and `import.meta.env`, `Deno.env.get('X')` |
   | Python                 | `os.getenv('X')`, `os.environ['X']`, `os.environ.get('X')`, `getenv('X')`, `environ['X']`, `environ.get('X')`                            |
   | Go                     | `os.Getenv("X")`, `os.LookupEnv("X")`                                                                                                    |
   | PHP, Laravel           | `env('X')`, `getenv('X')`, `$_ENV['X']`, `$_SERVER['X']`                                                                                 |
   | Rust                   | `std::env::var("X")`, `env::var("X")`, `env::var_os("X")`                                                                                |
   | Ruby                   | `ENV['X']`, `ENV.fetch('X')`                                                                                                             |
   | Java, Kotlin           | `System.getenv("X")`, `System.getenv().get("X")`                                                                                         |

   A name is upper case (`[A-Z][A-Z0-9_]*`). These are skipped, because no project documents them:

   - `NODE_ENV`, `CI` and what the system sets: `HOME`, `PATH`, `USER`, `LOGNAME`, `PWD`, `SHELL`, `TMPDIR`, `TERM`, `COLUMNS`, `EDITOR`, `PAGER`, `LANG`, `LC_*`, and on Windows `COMPUTERNAME`, `USERNAME`, `USERPROFILE`, `APPDATA`, `TEMP`, `TMP` and the like;
   - the default variables of GitHub Actions (`GITHUB_SHA`, `RUNNER_TEMP` and the rest of its list), but not `GITHUB_TOKEN`;
   - `MODE`, `BASE_URL`, `PROD`, `DEV`, `SSR` and `SITE` on `import.meta.env`, which Vite and Astro set themselves;
   - the request values a web server sets in `$_SERVER` and in a WSGI `environ` (`HTTP_*`, `REQUEST_*`, `SERVER_*` and the like, plus `HTTPS`, `AUTH_TYPE` and `UNIQUE_ID`, which carry no prefix).

   A line that sets or deletes a variable (`process.env.X = '1'`, `delete process.env.X`) does not read it, and a line that is a comment as a whole reads nothing. Lines of prose files (`.md`, `.txt`, `.rst` and the like) and of files under `.github/` are not read: a workflow sets the variables of its own steps.
5. A variable counts as listed when the reference file has an `X=`, `export X=` or commented `# X=` line. For the rest, the model reads this note right after the commit's result:

       env-sync: this commit reads env variables .env.example lacks: STRIPE_KEY (src/pay.ts:12) · REDIS_URL (app/cache.py:4). Add them to .env.example with a placeholder value, never a real secret.

   Each variable is named once per reference file, at its first added line. At most 10 are named per reference file, the rest are counted. When several reference files lack a variable, the model reads one note for each.
6. At the same moment you get one line in the transcript, so you see what the model was told. It holds the variables alone, without the instruction:

       env-sync: env variables .env.example lacks: STRIPE_KEY (src/pay.ts:12) · REDIS_URL (app/cache.py:4)

   Several reference files share the one line:

       env-sync: env variables apps/web/.env.example lacks: STRIPE_KEY (apps/web/src/pay.ts:12); .env.example lacks: REDIS_URL (app/cache.py:4)

   The note and the line are separate channels: the model never reads the line, and you never read the note.
7. With the [sidebar](../sidebar) open, the variables go into its stream instead, one line per variable (the name red, where it is read faint, and with several reference files also the file that lacks it), and the transcript stays clean. The entry stays until newer ones push it off the pane. Without the sidebar, the line lands in the transcript as above.
8. A finding is never a remembered answer. Each measure, after every later commit and before a guarded git command, reads both sources again and looks for the nearest reference file again, so a finding closes in two ways:

   - the reference file now lists the variable;
   - the file whose added lines read it no longer reads it, because the code was changed or reverted. A file that is gone reads nothing either. When the commit moved the read to another file with the same reference file, a renamed one for example, the finding stays open and names that file.

   A variable that settled leaves the finding at once, and the entry is cleared when nothing is left. A green entry says why:

       env-sync: .env.example now lists the variables it lacked: STRIPE_KEY · REDIS_URL
       env-sync: the code no longer reads: STRIPE_KEY

   With the sidebar closed the same text is one transcript line. The model reads none of this: the finding closed through its own work, so a note would only repeat what it just did. A file that is there but cannot be read keeps its variable open, because an unread file proves nothing.

   Each repository keeps a finding of its own, and each finding is measured in the repository it came from, wherever the shell went since. A `cd` into another repository neither closes nor measures it there. Each repository has its own sidebar section, so closing one leaves the other's entry standing. A name that two reference files lack is open twice, and adding it to one file leaves the other open. Every text names a reference file of the repository the session started in by its path from the root (`.env.example`, `apps/web/.env.example`), and that of any other repository by its full path (`/Users/you/lib/.env.example`), so neither you nor the model adds the variable to the wrong file.
9. A finding the model did not close is measured again at the end of each main-loop turn, and whatever is left reaches the model with your next prompt, one note per reference file:

       env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.

   That is one round of notes per turn, not one per prompt. Without it the finding would be said once, at the commit, and then sit in the pane while the model forgot about it. You read nothing new, because the pane already shows the same finding. A mod turned off since the turn ended sends nothing.
10. In `deny` mode the mod also stops `git commit`, `git push` and `git merge` while a finding is open in any repository. Before it stops one it measures every finding again, so a commit that added the variables, or one that took the reads out, opens the gate by itself. It stops every commit, push and merge alike: also `git add x && git commit`, a `--dry-run` or a `--help`, a git call written in quotes or after a backslash (`bash -c "git push"`, `\git commit`), and one whose directory the mod cannot read (`cd $D && git commit`). Telling those apart means reading the command as the shell would, and quotes, backquotes and backslashes each turned such a call into a real commit. A gate that cannot measure, for example because the store cannot be read, stops the command too:

        stopped: the gate could not measure the open variables (<reason>). Run the command again; there is no way around this gate.

    There is no bypass; only you turn the gate off, with `/env-sync mode note`. `note` mode is the default and stops nothing.

A git error is written as a yellow entry (a transcript line with the sidebar closed), once until a different error comes, and the commit's result stays as it was. A repository whose git or reference file fails leaves the others alone: a command that committed in several repositories still gives each of the others its note, a repository git could not read before the command gets no note for that commit (with no HEAD from before, an older commit could pass for this one), and at the turn's end the others are still measured and closed. A finding that could not be measured stays open, and its note still reaches the model with the next prompt. A step of the mod that fails (the session start, the turn end, a prompt) lets the event go on as it would without the mod, and one line names the step, for example `the turn end step failed, ...`, once until it fails another way. That line is a yellow entry too (a transcript line with the sidebar closed).

In the live check the model added `process.env.STRIPE_KEY` to a file in a repository whose `.env.example` listed only `DB_URL`, committed it, and quoted the note word for word.

## Command

    /env-sync                 on or off, the mode, and each reference file with the variables it still lacks
    /env-sync on | off        on by default
    /env-sync mode note       note only; the default
    /env-sync mode deny       a commit, a push and a merge also stop while a variable is missing

`off` and `mode` work only when you run them, in the terminal or over Remote Control. A run from another plugin or an automated caller is refused, because the model can start one and the gate holds the model. The status and `on` answer every caller.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install env-sync@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=env-sync}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.env.get (via beforeCommit), $.fs.exists (via referenceIn, standingDir, stillRead), $.fs.read (via listedIn, stillRead), $.process.run (via git, homeRootOf, repoAt), $.session.cwd (via beforeCommit), $.session.root (via grouped, repoAt, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L2: it runs processes.

    1. Reads:    the Bash command text; HOME, for a `~` in it; the nearest reference file above each changed file, never above the repository root; each file an open finding came from, again, in its own repository, also at the turn's end; through git, the commit's added lines
    2. Runs:     git rev-parse, git reflog and git show, read-only, by argv: for a command that names `git commit`, rev-parse before and after it in each listed directory, then one reflog and one show in each repository it committed in, and where the root holds no reference file a show of the changed files' names first; git rev-parse once at the session start; nothing at the turn's end or at the gate
    3. Sends:    a note to the model per reference file after the commit's result, one more per reference file with the next prompt while a finding stands there, and one line to the transcript; nothing leaves the machine
    4. Persists: in $.store, the on/off setting and the mode
    5. Hostile input: the directory comes from the command text and reaches git only as the working directory, never through a shell; the note names variables, never a value from .env.example

## Limits

- A variable read through a config layer (Laravel `config('x')`, a settings class, `dotenv` schema files) is not seen, and neither is a name built at run time (`process.env[name]`) or a `const { ... } = process.env` written over several lines.
- A reference file is read from the disk, also when git ignores it. An ignored `apps/web/.env.template` comes before a committed `.env.example` at the root.
- The mod does not know which app loads a shared package. A variable that `packages/db` reads and only `apps/web/.env.example` lists counts as missing in the nearest reference file above `packages/db`, and is not checked when there is none.
- The mod reads the command as text. The gate reads it three ways (as written, with quotes and backslashes removed, and each quoted run as a command of its own), but a name the shell builds at run time (`$g commit`, `$(...)`), a script and a git alias (`git ci`) are not seen and pass the gate. The check after a commit does not see them either.
- A `cd` or `git -C` whose directory the shell rewrites first (`cd $D`, `cd ~other/x`, `cd pkg-*`, `cd {a,b}`, a backquote) names no directory the mod can tell. That commit is not checked, and the yellow line names the word, for example `the commit's directory is not known: cd $D`. A single-quoted word stays literal. A text that only names a commit after such a `cd` (`cd $D && echo "git commit"`) writes the same yellow line, because the text cannot be told from a commit. Such a word inside a quoted text that runs no commit (a commit message, an `echo`) is not read as a directory.
- A command that names more than 16 directories is not checked, and the yellow line says `the command names more than 16 directories`.
- A commit that `--git-dir`, `--work-tree`, `GIT_DIR=` or `GIT_WORK_TREE=` sends to another repository is not checked, and the yellow line says `git --git-dir or --work-tree` or `GIT_DIR`. A `-C` that only the text with its quotes removed shows (`g"i"t -C sub commit`) is not checked either, and the yellow line says `git -C in quoted words`.
- A `cd` the text does not hold (one run by `source`, a script, a shell function, an alias or an `eval` of a variable) is not seen, so a commit made after it in another repository is not checked. A `cd` the shell runs more than once (in a loop, or a function called twice) is followed once.
- A finding is measured in the files on the disk. A commit its own command leaves again (`git commit -m x && git switch main`) is named only when the files of the other branch hold the read too, and not at all when `HEAD` ends on the commit it started from.
- A merge commit's combined diff is not read.
- When the shown files of a commit fill more than 4 MiB, the commit is not checked, and the yellow line says `git's answer is too long to read whole`. Only files whose changed lines may read a variable are shown, so a large lockfile does not count.
- The `deny` mode has no bypass. When a finding cannot be fixed, you turn the gate off with `/env-sync mode note`.
- The findings live in the window's memory. They outlive `/clear`, a resume and `/branch`, because the variable is still missing. A restart or a hooks reload drops them, and the next commit that reads the variables reports them again.
- A finding is measured against the file the commit read the variable in. A read moved to another file counts as gone while that move is not committed, and the commit that adds it elsewhere reports it again.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
