# dep-sentinel

![](.claude-plugin/icon.png)

When the model installs a package, it types a name from memory. That name can be misspelled, point to a package that does not exist, belong to a look-alike published last week, or pin a version with known vulnerabilities. This mod checks every package before the install runs: it asks the package's registry and OSV.dev, and it stops the install when something is wrong. The model reads why, and which version is the latest.

## What it does

1. It reads the Bash command without a shell and finds the packages it installs:
   - npm: `npm install|add` and npm's other names for it (`i`, `in`), `pnpm add|install`, `yarn add`, `yarn global add`, `yarn workspace <name> add`, `bun add|install`;
   - PyPI: `pip install`, `python -m pip install`, `uv add`, `uv pip install`, `uv tool install`, `pipx install`, `poetry add`;
   - Go: `go get`, `go install`;
   - crates.io: `cargo add`, `cargo install`;
   - Packagist: `composer require`, `composer global require`.

   The tool can stand behind a path (`.venv/bin/pip`), a version (`pip3.12`), a `VAR=value`, `sudo`, `env`, `timeout` and the like, or in a subshell. An option and its value name no package (`npm --prefix web install x`), and neither does a comment, a redirection or the body of a heredoc. An npm alias (`x@npm:react@18`) is checked as the package it installs. A local path, a URL, a git source, a requirements file (`-r`) and an editable install (`-e`) are not checked. Every other package of the command is, ten at a time.
2. For each package it asks the registry: registry.npmjs.org, pypi.org, proxy.golang.org, crates.io or repo.packagist.org. A Go package path is looked up at its module, the nearest parent path the proxy knows. Claude Code hands a mod at most 4 MiB of an answer and cuts the rest without a sign, and a registry document can be larger (webpack 5 MB, vite 39 MB, grpcio on PyPI 10 MB). For such an npm package the mod runs `npm view --json -- <name> time.created dist-tags.latest versions` instead; without npm on the PATH the package stays unchecked. crates.io is asked again without the version list, and of a PyPI document the part before the cut is read, which holds the latest version and the first uploads. A larger answer from Packagist is reported as unchecked, by name.
3. It asks OSV.dev for known vulnerabilities of the version that would be installed: the pinned version, else the latest. A Go package is asked for under its module.
4. It stops the install when:
   - the registry does not know the package, or every version of it was unpublished from npm. When the command names a registry of its own (`--registry`, `--index-url`, `--find-links` and the like), an unknown package runs, because that registry may hold it;
   - the name is one or two edits away from a popular package name (one edit under 7 characters, none under 4), unless the package is over a year old with 10 or more versions;
   - the package was first published less than 7 days ago; a new version of an older package is not stopped;
   - an exact pin (`lodash@4.17.15`, `requests==2.25.0`, `tokio@=1.38.0`, `go get x@v1.9.0`, `vendor/pkg:2.0.0`) is not the latest version; the reason names the latest, and also the latest in the same major version when that differs;
   - OSV.dev lists a known vulnerability for that version; the reason names the ids and the versions that fix them.
5. The model reads the reasons as the command's error, with the instruction to install the latest version or the right name. When you need exactly that package, the model tells you why and runs the command again with the `DEP_SENTINEL_SKIP=1` prefix. That install runs whatever the check says. The check runs beside it, and you read one line that names each package. A known vulnerability stands in that line, and the model reads it as a note too:

       dep-sentinel: skipped on request: lodash@4.17.15 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.21

   No other reason is said, because the prefix answers it. A package whose check could not finish is named with the reason (`lodash (not checked: api.osv.dev answered HTTP 503)`) and does not count as an unchecked package below.
6. When a registry or OSV.dev cannot be reached, the install runs, and the model reads which package ran unchecked and why. At the same moment you get one line in the transcript:

       dep-sentinel: the install ran unchecked for: lodash (api.osv.dev answered HTTP 503)

   The note and the line are separate channels: the model never reads the line, and you never read the note.
7. With the [sidebar](../sidebar) open, the unchecked and the skipped packages go into its stream instead, one line per package, and the transcript stays clean. An unchecked package shows its name red and the reason faint. A package skipped on request is yellow, because you asked for it, and a known vulnerability of it is red. An entry stays until newer ones push it off the pane. With the sidebar closed, or not installed, the lines land in the transcript as above. A failed step of the mod goes the same way, as one yellow line.

8. An unchecked finding is never a remembered answer. The check it is owed runs again, so it closes in two ways. A later install of the same package in the same ecosystem checks it (an npm `lodash` does not close a PyPI `lodash`, and an install that was stopped or whose command failed closes nothing), and a guarded git command runs the check itself, in both modes. The entry is cleared and a new one takes its place:

       dep-sentinel: a later install checked the packages that stayed unchecked: lodash
       dep-sentinel: the registry and OSV.dev answered for the packages that stayed unchecked: lodash

   A package the registry and OSV.dev answer for closes at once, also while another one stays open, and the closing line names every package of the finding once none is left. Whatever the late answer has to say gets its own entry as the package closes, because the install it belongs to already ran. There the pinned old version and `has N known vulnerability(ies)` are red, the latest version and `fixed in X` green, and `no fixed version is listed` and the age of a new package yellow:

       dep-sentinel: the check that was owed says: lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.22

   With the sidebar closed the same texts are transcript lines. The model reads no closing line. What a late answer has to say reaches the model too, once, with its next prompt, because the model is the one to replace the package:

       dep-sentinel checked packages after they were installed unchecked, and it would have stopped them: lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.22. Install the latest version or the right name instead, or take the package out, and tell the user.

9. The same check runs at the end of each main-loop turn, and the packages still open reach the model as one note with its next prompt:

       dep-sentinel: 1 package(s) are still installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, or take the package out.

   That is one note per turn, not one per prompt. A finding the turn's end could not measure (the settings could not be read) stays open, and its note still reaches the model with your next prompt. A note whose prompt another mod dropped goes with the prompt after it. A turn that ends while the mod is off owes no note. Without it the finding would be said once, at the install, and then sit in the pane while the model forgot it. You read nothing new, because the pane already carries the same finding.

10. In `deny` mode the mod also stops `git commit`, `git push` and `git merge` while a package stays unchecked. The gate runs the owed check first, so a package that failed only because the network was down opens the gate by itself. A package the registry still does not answer for stops the command. The gate has no exception: a call that only asks (`--dry-run`, `-h`, `--help`) stops too, and there is no bypass; only you turn the gate off, with `/dep-sentinel mode note`. A `git` after a quote, a backquote or a backslash stops too (`bash -c "git commit"`, `` `git push` ``, `\git merge`), and so does a command that only names `git commit` in its text, such as `echo "git commit"`. A word that bash runs as `git commit` once it removes quotes and backslashes stops too: `git "commit"`, `g"i"t push`, `git c\ommit`, and a `commit` on the next line after a trailing backslash. `note` mode is the default and stops no git command, but it runs the same check at a git command, so a settled finding does not stay in the pane. An install is stopped in both modes, as above.

In the live check `npm install --dry-run lodash@4.17.15` was stopped with the latest version 4.18.1 and 5 OSV ids, `npm install --dry-run lodahs` was stopped as a look-alike of lodash with OSV id MAL-2025-25502, and `npm install --dry-run left-pad` ran.

## Command

    /dep-sentinel                 on or off, the mode, and the packages still unchecked
    /dep-sentinel on | off        on by default
    /dep-sentinel mode note       an unchecked package is only reported; the default
    /dep-sentinel mode deny       a commit, a push and a merge also stop while a package stayed unchecked

`off` and `mode` work only when you run them, in the terminal or over Remote Control. A run from another plugin or an automated caller is refused, because the model can start one and the gate holds the model. The status and `on` answer every caller.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install dep-sentinel@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=dep-sentinel}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.clock.now (via checkInstall, gate, recheckNow, runSkipped), $.command.register (via startSteps), $.http.fetch (via fetchText, osvCheck), $.process.run (via npmView), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L3: it reaches the network.

    1. Reads:    the Bash command text
    2. Runs:     npm view, only for an npm package whose registry document passes the 4 MiB a fetch reads
    3. Sends:    each package name, and its version, to its public registry and to api.osv.dev, at an install and again at a guarded git command and at each turn's end while a finding is open; a note to the model and one line to the transcript when a check failed or a skipped install brought a known vulnerability, and one more note with the next prompt while a finding stands or when a late check found something; nothing else leaves the machine
    4. Persists: in $.store, the on/off setting and the mode
    5. Hostile input: a package name comes from the model's command; it reaches a registry only inside a URL path or a JSON body, and a registry answer is read as data

## Limits

- The popular-name list is fixed in `hooks/popular.ts` (about 150 npm and PyPI names, fewer for the other registries). A look-alike of a package not on the list goes unseen.
- A version range (`^18`, `>=4`, `cargo add serde@1.0`) is not stopped as old, because the installer resolves it. Its latest version is checked on OSV.dev.
- npm package documents are large (16 MB for typescript, measured), so a check can take a few seconds. The result of a skipped install waits for its check too. A registry that does not answer holds it for 30 seconds at each request, and `npm view` for at most 60.
- An install that a script, an alias or a lockfile runs (`npm ci`, `pip install -r`) is not checked. Neither is one inside another command's text (`bash -c "npm i x"`, `docker exec`, `ssh`), nor a package a command runs without installing it (`npx`, `pnpm dlx`, `uvx`).
- A registry that a file or a setting names (`.npmrc`, `pip.conf`, `GOPRIVATE`) is not read, so a private package from there is stopped as unknown. The model runs that install with the `DEP_SENTINEL_SKIP=1` prefix, or names the registry in the command.
- `cargo install x --version 1.2.3` is checked at the latest version; `cargo install x@1.2.3` at the pinned one.
- A Go module without a tagged version (golang.org/x/exp) has no known first publish time, so its age stops nothing.
- The unchecked packages live in the window's memory. They outlive `/clear`, a resume and `/branch`, because the package is still installed, and they are gone when the mod reloads or Claude Code closes.
- The `deny` mode has no bypass. When a registry stays unreachable, you turn the gate off with `/dep-sentinel mode note`.
- A git command while a finding is open waits for that check, so the first commit after a failed install takes as long as the registry does.
- The gate reads the command text only. A name the shell builds at run time (`$g commit`, `$(...)`, `eval` of built text), a script file or a git alias (`git ci`) is not stopped.
- A gate that fails (an error, or its hook runs out of time) stops the command in `deny` mode with `stopped: the gate could not measure the open packages (<reason>)` while a package is open; running the command again measures again. An install whose check fails that way runs, and its packages are named unchecked with that reason, as when a registry cannot be reached.
- A step of the mod that fails at a session start, a turn's end or a prompt lets the event go on, and you read one line such as `the turn end step failed, <reason>`; the same failure again writes no new line.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
