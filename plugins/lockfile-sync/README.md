# lockfile-sync

![](.claude-plugin/icon.png)

The model adds a dependency to `package.json`, commits that file alone, and the lockfile stays behind. The next `npm ci` fails in CI, or a teammate installs a different version than the one you tested. This mod tells the model when a commit changes the dependencies of a manifest but not its lockfile. After each `git commit` the model runs, the mod adds the manifests whose lockfile the commit left out to the commit's result. The commit itself is never stopped.

## What it does

1. The mod hooks the Bash tool. A command that runs `git commit` is checked, also `git -C <dir> commit`, with git's global options in front, or inside quotes, a backquote or a word bash builds (`bash -c "git commit"`, `g"i"t commit`): the check reads git the three ways the gate does. A `--dry-run`, a `--help` or a text that only names a commit is read too and says nothing, because `HEAD` does not move.
2. Before the command runs, it lists every directory the commit may run in: the session's directory, and each directory a `cd`, `pushd` or the commit's `git -C` in the text leads to from one already listed, taken in the order the text gives them, also inside quotes, backquotes and an `eval`. A `cd` counts only where bash reads a command name (`git add ci/cd` and `echo cd` move nothing), and each directory word is read as bash reads it (`"my dir"/sub`, `my\ dir`). Text alone cannot tell which `cd` the shell runs or where (a subshell, `$(...)`, a heredoc, an `if` branch), so every one is followed, and the directory the shell commits in is always on the list. It records the repository and `HEAD` of each listed directory; a directory that is not there yet is read through the nearest one above it that is, so a directory the command makes inside a repository belongs to that repository. A directory that is no repository yet is no failure: the command may make it.
3. After a successful command it asks git about each listed directory again. A commit counts in each repository whose `HEAD` moved, or, in a repository the command made or cloned, whose last move of `HEAD` was a commit; commits in two repositories are both checked. For each such commit it lists the added and modified files with `git show --name-status HEAD`, and pairs each manifest with its lockfile:

   | Manifest | Lockfile |
   |---|---|
   | `package.json` | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb` |
   | `composer.json` | `composer.lock` |
   | `Cargo.toml` | `Cargo.lock` |
   | `go.mod` | `go.sum` |
   | `pyproject.toml` | `poetry.lock`, `uv.lock`, `pdm.lock` |
   | `Pipfile` | `Pipfile.lock` |
   | `Gemfile` | `Gemfile.lock` |
   | `pubspec.yaml` | `pubspec.lock` |
   | `mix.exs` | `mix.lock` |

   The lockfile is the first one on disk from the manifest's directory up to the repository root, so a workspace package pairs with the root lockfile. A manifest without a lockfile on disk is left alone: the project does not keep one.
4. When the commit leaves that lockfile out, the mod first asks the lockfile's own package manager whether the lockfile still fits the manifest. It runs the check by argv in the lockfile's directory, with a 60 s limit:

   | Lockfile | Check | Behind when |
   |---|---|---|
   | `Cargo.lock` | `cargo metadata --locked --format-version 1 --manifest-path <manifest>` | `cannot update the lock file` |
   | `package-lock.json` | `npm ci --dry-run --ignore-scripts` | `are in sync` in the failure |
   | `pnpm-lock.yaml` | `pnpm install --frozen-lockfile --lockfile-only --ignore-pnpmfile --ignore-scripts` | `don't match specifiers` |
   | `bun.lock`, `bun.lockb` | `bun install --frozen-lockfile --dry-run --ignore-scripts` | `lockfile had changes` |
   | `yarn.lock` (v1) | `yarn check` | `Lockfile does not contain pattern` |
   | `composer.lock` | `composer validate --no-check-all --no-check-publish --check-lock --no-plugins` | `lock file is not up to date` |
   | `go.sum` | `go mod tidy -diff` | the diff holds a `go.sum` hunk |
   | `uv.lock` | `uv lock --check` | `needs to be updated` |
   | `poetry.lock` | `poetry check --lock` | `changed significantly` |
   | `pdm.lock` | `pdm lock --check` | `satisfy the project requirements` |
   | `Pipfile.lock` | `pipenv verify` | `out-of-date` |
   | `Gemfile.lock` | `bundle lock --print` | the printed lockfile differs, platforms and the Bundler version aside |
   | `pubspec.lock` | `dart pub get --enforce-lockfile --dry-run` | `Unable to satisfy` |
   | `mix.lock` | `mix deps.get --check-locked`, with `MIX_DEPS_PATH` in `$TMPDIR/lockfile-sync` | `mix.lock is out of date` |

   Each check was measured to write nothing into the repository. A pass means the lockfile fits and no finding opens: a `features` change in `Cargo.toml` that pulls in no new crate opens nothing, and a `features = ["derive"]` that pulls in `serde_derive` does. A failure that says the lockfile is behind opens the finding. Any other answer proves nothing: the tool is not installed, it ran past the limit, it failed for another reason, the lockfile is a Yarn 2+ `yarn.lock`, or the manifest or the lockfile differs from `HEAD` in the working tree. The check reads the working tree and the finding speaks of the commit, so a lockfile written but left out of the commit would read as in step. A tool that did not start is logged once:

       lockfile-sync: cargo did not run: <reason>; the manifest's diff decides

   Then the mod reads the manifest's diff (`git show --unified=20 HEAD -- <manifest>`) and checks where the changed lines sit. Only a change that can change the lockfile counts:

   | Manifest | Counts | Does not count |
   |---|---|---|
   | `package.json`, `composer.json` | `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`, `overrides`, `resolutions`, `require`, `require-dev` and the like | `scripts`, `version`, other keys |
   | `Cargo.toml`, `pyproject.toml`, `Pipfile` | `[dependencies]`, `[dev-dependencies]`, `[target.*.dependencies]`, `[project]`, `[tool.poetry.dependencies]`, `[packages]` and the like | `[package]`, `[tool.ruff]`, other tables |
   | `go.mod` | `require`, `replace`, `exclude` lines and blocks | `go 1.22`, `module` |
   | `Gemfile` | `gem`, `source`, `gemspec`, `group` lines | comments |
   | `pubspec.yaml` | `dependencies`, `dev_dependencies`, `dependency_overrides` | other keys |
   | `mix.exs` | every change | |

   The section of a changed line is read from the whole manifest (`git show HEAD:<manifest>`), not from the diff's own 20 lines of context: a change 40 lines into a `package.json` never reaches the root `{` inside the hunk, and every root-level key would read as a dependency. A key or table the manifest itself does not place counts, so a file that cannot be read still gets the note.
5. The model reads this note after the commit's result:

       lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum. Run the package manager's install so the lockfile matches, and commit it.

6. At the same moment one line reaches the transcript, so you see what the model was told. The line holds the pairs alone, without the instruction:

       lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum

   The note and the line are separate channels: the model never reads the line, and you never read the note.
7. While the [sidebar](../sidebar) is open, those pairs go there instead, one line per pair (the lockfile red, `but not` faint), as an entry in its stream, and the transcript stays clean. The entry stays until newer ones push it off the pane. With the sidebar closed, or without that mod installed, the transcript line is written as above.

8. Each commit that leaves a lockfile out opens its own finding, with its own sidebar entry keyed by its manifests. A later commit adds its finding beside the open ones and never writes over one; a pair an open finding already names is not opened twice. Every finding closes on its own measure.

   Each finding belongs to the repository its commit was made in and is measured there, wherever the shell went since: a `cd` into another repository neither closes it nor measures it there. Its sidebar entry is keyed by that repository too, so two repositories never share one. Every text names the files of the repository the session started in by their bare name, and those of any other repository by their full path (`/Users/you/lib/package-lock.json`), so neither you nor the model installs in the wrong directory.

   A finding is never a remembered answer. Each measure, after every later commit, at the end of each main-loop turn and before a guarded git command in `deny` mode, asks git and the package manager again, so a finding closes three ways:

   - the lockfile was written: a later commit changed it, or `git status --porcelain` shows it changed in the working tree;
   - the package manager reads the lockfile as in step with the manifest (the check of step 4);
   - the check proves nothing and the manifest asks for no lockfile change any more: `git log -1 -- <lockfile>` names the commit that last wrote the lockfile, and the manifest's diff against that commit touches no dependency. A change that was reverted reads this way. A lockfile the package manager reads as behind stays open whatever the diff says.

   The entry is cleared and a green one says which of the three it was:

       lockfile-sync: a later change brought the lockfiles along: package-lock.json
       lockfile-sync: cargo reads Cargo.lock as in step with Cargo.toml
       lockfile-sync: the dependencies match the lockfile again: package.json

   With the sidebar closed the same text is one transcript line. The model reads nothing of this: the finding closed by its own work, so a note would only repeat what it just did.

9. A finding the model did not close is measured again at the end of each main-loop turn, and what is left reaches the model as one note with its next prompt:

       lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written, or take the dependency change back.

   One note per turn, not one per prompt, and one note for every repository's pairs together. Without this the finding would be said once, at the commit, and then stand in the pane while the model forgot it. You read nothing new: the pane already carries the same finding. A mod turned off since the turn ended sends nothing. A finding the turn's end could not measure (the settings could not be read) stays open, and its note still reaches the model with your next prompt. A turn that ends while the mod is off owes no note.

10. In `deny` mode the mod also stops `git commit`, `git push` and `git merge` while a lockfile is behind in any repository. Before it stops one it runs both measures for every finding, each in its own repository, so a lockfile the package manager just wrote, and a dependency change that was taken back, each open the gate themselves. It stops every commit, push and merge alike: also `git add x && git commit`, a `--dry-run` or a `--help`, a git call written in quotes or after a backslash (`bash -c "git push"`, `\git commit`), and one whose directory the mod cannot read (`cd $D && git commit`). Telling those apart means reading the command as the shell would, and quotes, backquotes and backslashes each turned such a call into a real commit. A gate that cannot measure stops the command too: the store cannot be read, or git fails in a repository that is still on disk:

        stopped: the gate could not measure the open lockfiles (<reason>). Run the command again; there is no way around this gate.

    There is no bypass; only you turn the gate off, with `/lockfile-sync mode note`. `note` mode is the default and stops nothing.

A git error is written as a yellow entry (the transcript line with the sidebar closed), once until a different one comes, and the commit's result stays as it was. A git error in one repository leaves the notes of the other repositories the same command committed in, a repository git could not read before the command gets no note for that commit (with no HEAD from before, an older commit could pass for this one), and the turn's end still measures the findings of the other repositories; what stands, the unmeasured one included, still reaches the model with the next prompt. A step of the mod that fails (the session start, the turn end, a prompt) lets the event go on as if the mod were not there, and one line names the step, for example `the turn end step failed, ...`, once until the step fails another way.

In the live check the model raised a `package.json` dependency, committed only that file, and quoted the note word for word.

## Command

    /lockfile-sync                 on or off, the mode, and the lockfiles still behind
    /lockfile-sync on | off        on by default
    /lockfile-sync mode note       note only; the default
    /lockfile-sync mode deny       a commit, a push and a merge also stop while a lockfile is behind

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install lockfile-sync@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=lockfile-sync}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.env.get (via tmpDir), $.fs.exists (via isRepo, lockOnDisk, standingDir), $.fs.read (via treeText), $.process.run (via git, homeRootOf, lockVerdict, repoAt), $.session.cwd (via beforeCommit), $.session.root (via isHome, repoAt, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via logOnce, toPerson, toolFailed)

Reach L3, runs processes that reach the network.

    1. Reads:    the Bash command text; whether lockfiles exist in the repository; whether each directory the command names, and each repository root with its `.git`, exists; each open finding's manifest and lockfile in the working tree of its own repository; through git, the commit's file list, manifest diffs and each manifest at HEAD; TMPDIR
    2. Runs:     git rev-parse, git reflog, git show, git status, git log and git diff, read-only, by argv; and the lockfile's package manager check of step 4, once per manifest without its lockfile at a commit and once per open pair at each measure, also at the turn's end
    3. Sends:    a note to the model after the commit's result, one more with the next prompt while a finding stands, and one line to the transcript; the package manager may ask its registry for the package metadata it resolves against
    4. Persists: in $.store, the on/off setting and the mode; the package managers keep their own caches, and mix fetches into $TMPDIR/lockfile-sync/mix-deps
    5. Hostile input: the directory comes from the command text and reaches git and the package manager only as the working directory, never through a shell; manifest paths reach them as one argv entry. The check runs code the project holds: a Gemfile is Ruby and a mix.exs is Elixir, and both are evaluated. npm, pnpm and bun run with --ignore-scripts, pnpm with --ignore-pnpmfile, and composer with --no-plugins, so their project scripts and plugins do not run

## Limits

- Where the package manager check proves nothing, the mod compares file names and diff sections alone, and does not check that the lockfile's content matches the manifest.
- The verdict is the package manager's own: `npm ci` does not compare the root package's `version`, and `yarn check` reads a lockfile that still lists a removed dependency as in step.
- A Yarn 2+ `yarn.lock` has no check here: `yarn install --immutable` links `node_modules` into the project, and `--mode=update-lockfile` does not combine with `--immutable`.
- While a finding stands, its check runs again at every main-loop turn's end, up to 60 s per pair.
- A lockfile no commit ever wrote has nothing to compare the manifest against, so only the first measure can close its finding.
- Two lockfiles of one manager in one directory (a `yarn.lock` beside a `package-lock.json`) pair with the first in the table.
- The mod reads the command as text. The gate reads it three ways: as written, with its quotes and backslashes removed, and each quoted run as a command of its own. A name the shell builds at run time (`$g commit`, `$(...)`), a script and a git alias (`git ci`) are still not seen and pass the gate; the check after a commit does not see them either.
- A `cd` or `git -C` whose directory the shell rewrites first (`cd $D`, `cd ~/x`, `cd pkg-*`, `cd {a,b}`, a backquote), and a bare `cd` that goes home, name no directory the mod can tell. That commit is not checked, and the yellow line names the word, for example `the commit's directory is not known: cd $D`. A single-quoted word stays literal. A text that only names a commit after such a `cd` (`cd $D && echo "git commit"`) writes the same yellow line, because it cannot be told from one. Such a word in a quoted text that runs no commit (a commit message, an `echo`) is not read as a directory.
- A command that names more than 16 directories is not checked, and the yellow line says `the command names more than 16 directories`.
- A commit that `--git-dir`, `--work-tree`, `GIT_DIR=` or `GIT_WORK_TREE=` sends to another repository is not checked, and the yellow line says `git --git-dir or --work-tree` or `GIT_DIR`. A `-C` that only the text with its quotes removed shows (`g"i"t -C sub commit`) is not checked either, and the yellow line says `git -C in quoted words`.
- A `cd` the text does not hold (one run by `source`, a script, a shell function, an alias or an `eval` of a variable) is not seen, so a commit made after it in another repository is not checked. A `cd` the shell runs more than once (in a loop, or a function called twice) is followed once.
- A merge commit's combined diff is not read.
- The `deny` mode has no bypass. When a finding cannot be fixed, you turn the gate off with `/lockfile-sync mode note`.
- The gate reads any change to the lockfile in the working tree as the fix; it does not check what that change holds.
- Findings live in the session's memory. A `/clear` or a compaction keeps them, because the lockfile is still behind on disk: the next main-loop turn's end measures them again and sends the model what still stands. A restart or a hooks reload starts with none. A finding opens again only when a later commit changes that manifest's dependencies without its lockfile.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
