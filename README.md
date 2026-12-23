# claude-code-mods

Claude Mods for Claude Code. A Claude Mod is a Claude Code plugin whose `hooks/hooks.json` names a TypeScript module. The module exports `register(on, options)`, where `options` holds the plugin's `userConfig` values, and each hook is `on("event", matcher, async ($, e, next) => result)`. `$` is the engine interface, `e` is the event, and `next(e)` runs every hook beneath and then the engine.

Function hooks are early access. Claude Code loads them by default, and the API can change between releases.

Every mod has a page of its own at [cc-mods.keremgok.tr](https://cc-mods.keremgok.tr), in English and in Turkish. The site is built from this repository: a mod's `README.md` is its English page and its `README.tr.md` the Turkish one, so a push to `main` publishes both.

## Install

```sh
claude plugin marketplace add KilimcininKorOglu/claude-code-mods
claude plugin install <mod>@kilimcininkoroglu-mods
```

## After installing

1. Restart Claude Code. A session that was open during the install does not load the mod.

Each mod README has an "After installing" section when that mod needs more.

## Update

```sh
claude plugin marketplace update kilimcininkoroglu-mods
claude plugin update <mod>@kilimcininkoroglu-mods
```

Then restart Claude Code, or run `/reload-plugins` in each open session.

## Mods

| Mod                                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                              | Reach |
|----------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-------|
| [task-poke](plugins/task-poke)               | Submits a continue prompt while the task list has unfinished tasks, at most 99 times in a row by default, and turns the task tools on for every model unless `CLAUDE_CODE_ENABLE_TODO_TOOLS` is set.                                                                                                                                                                                                                      | L2    |
| [limit-watch](plugins/limit-watch)           | Shows the subscription usage limits, the per-model weekly ones such as Fable's included, in the shared sidebar with a reset countdown and a projection, or in the transcript when their state changes, opens a /limit-watch pane, gives the model a tool that reads them, logs once when a limit passes 80% and 95%, tells the model when one passes 80%, 90% and 95%, and stops sampling entirely with /limit-watch off. | L3    |
| [memory-save](plugins/memory-save)           | Loads `MEMORY.md` into the session and saves project learnings to it after every turn through a tool-less fork in the background, without blocking the stop.                                                                                                                                                                                                                                                              | L2    |
| [sage-memory](plugins/sage-memory)           | Keeps project and global memories in SQLite through a shared local daemon, hands the model the global rules at each context start, the trigger rules at every matching event and the entries that match its file tool calls, prompts and subagent tasks, and saves new ones with a haiku consolidator after each main-loop turn.                                                                                          | L3    |
| [cache-warm](plugins/cache-warm)             | Keeps the 1-hour prompt cache warm for a window you set, or with no end in every session under always, with one cache-shared fork per idle stretch and one keep-warm message after a resume, arms a window for you after a paid cold write, and shows the cache state, the cold price and this session's cold writes.                                                                                                     | L2    |
| [prompt-time](plugins/prompt-time)           | Draws the time under each of your messages and each text block of the model's replies, also for a resumed session whose transcript is 4 MiB or smaller. Display only: nothing reaches the model.                                                                                                                                                                                                                          | L1    |
| [prompt-deck](plugins/prompt-deck)           | Learns the short prompts you send often in this project and draws them, with the ones you pin by hand, above the prompt; with the prompt box empty, a digit key sends one at once.                                                                                                                                                                                                                                        | L2    |
| [config-parse](plugins/config-parse)         | Parses each JSON, YAML, TOML or `.env` file an Edit or Write touches, notes a parse error at once instead of at the next build, and says so again when a later edit fixes it.                                                                                                                                                                                                                                             | L2    |
| [shot-inline](plugins/shot-inline)           | Draws each PNG or JPG the model saves or reads under its tool row: pixels in kitty and Ghostty, quadrant block cells in every other terminal.                                                                                                                                                                                                                                                                             | L2    |
| [diagram-render](plugins/diagram-render)     | Renders the mermaid blocks of the model's replies with an installed `mmdc` after each turn and draws each picture under its reply.                                                                                                                                                                                                                                                                                        | L2    |
| [dep-sentinel](plugins/dep-sentinel)         | Checks each package the model installs against its registry and OSV.dev, and stops a missing, brand-new, look-alike, outdated or vulnerable one, naming the latest version.                                                                                                                                                                                                                                               | L3    |
| [i18n-watch](plugins/i18n-watch)             | After an edit that calls translation keys, names the keys the JSON, Laravel PHP, YAML or gettext locale files lack, and the languages that lack them.                                                                                                                                                                                                                                                                     | L2    |
| [env-sync](plugins/env-sync)                 | After each commit the model makes, names the env variables its added lines read that `.env.example` lacks, with the file and line of each.                                                                                                                                                                                                                                                                                | L2    |
| [sql-concat-watch](plugins/sql-concat-watch) | After an edit that builds SQL by joining or interpolating strings, names each line, so the model passes the values as query parameters.                                                                                                                                                                                                                                                                                   | L2    |
| [lockfile-sync](plugins/lockfile-sync)       | After each commit the model makes, names the manifests whose dependencies it changed without their lockfile (npm, Composer, Cargo, Go, Python, Bundler, Dart, Mix).                                                                                                                                                                                                                                                       | L3    |
| [bg-tasks](plugins/bg-tasks)                 | Shows the background shell tasks of the session in the shared sidebar with their ages, or in the transcript when the list changes, and stops one from the `/bg-tasks` pane.                                                                                                                                                                                                                                               | L2    |
| [sidebar](plugins/sidebar)                   | Opens one shared pane beside the transcript and draws the sections, lines and buttons every other mod writes into it through `$.sidebar`; each stream entry is stamped with its time and kept in a per-project log the next session takes back.                                                                                                                                                                           | L2    |
| [action-pin](plugins/action-pin)             | After an edit that adds a GitHub Actions step pinned to a tag or a branch, names the commit SHA to write instead, from the GitHub API.                                                                                                                                                                                                                                                                                    | L3    |
| [error-poke](plugins/error-poke)             | Sends one continue prompt after a turn an API error killed, so the half-done work carries on instead of the session going idle, at most 99 times in a row by default.                                                                                                                                                                                                                                                     | L2    |
| [context-restore](plugins/context-restore)   | Hands a skill or command call the current text of its file when the file changed on disk after the session loaded it, and hands the model a rules file or the global CLAUDE.md that changed on disk.                                                                                                                                                                                                                      | L1    |
| [mod-doctor](plugins/mod-doctor)             | Names each installed plugin, of every marketplace, whose local clone already offers a newer version, with the `claude plugin update` command that closes the gap.                                                                                                                                                                                                                                                         | L1    |
| [subagent-ledger](plugins/subagent-ledger)   | Shows each subagent of the session with its turns, time, model and tokens, the costliest first, yellow while it runs and green once it answered, and marks one that passed the token limit.                                                                                                                                                                                                                               | L0    |
| [slash-chain](plugins/slash-chain)           | Runs slash commands joined with `&&` one after another, waits for each command's turn, pane or dialog to end, and stops the chain at a command that failed or a turn that ended without an answer.                                                                                                                                                                                                                        | L2    |
| [desk-notify](plugins/desk-notify)           | Sends a desktop notification when a question, a plan or a permission prompt waits for your answer, and when a turn ends or fails.                                                                                                                                                                                                                                                                                         | L2    |
| [bash-diet](plugins/bash-diet)               | Shrinks each Bash result before the model reads it: per-command filters for git, test runners, linters, package managers, containers and file tools, the full output kept in a file.                                                                                                                                                                                                                                      | L2    |
| [session-watch](plugins/session-watch)       | Shows this session's state in the sidebar: context fill, token totals, cost, model and effort, the Claude Code version, the other sessions of this machine, and the git branch and status.                                                                                                                                                                                                                                | L2    |
| [idle-art](plugins/idle-art)                 | Draws an ASCII animation above the prompt while the model works: matrix rain, fire, an aquarium, a cat, or a GIF of your own imported as a character clip for every project. Display only: nothing reaches the model.                                                                                                                                                                                                     | L2    |
| [effort-auto](plugins/effort-auto)           | Has a small model rate how hard each prompt is and runs that turn and its subagents at the matching effort, within the levels you allow, on the models whose prompt cache survives an effort change.                                                                                                                                                                                                                      | L3    |
| [plan-split](plugins/plan-split)             | Runs the main loop on one model in plan mode and on another in every other mode, switched by itself, set with /plan-split and off until /plan-split on.                                                                                                                                                                                                                                                                   | L2    |
| [pin-note](plugins/pin-note)                 | Keeps the notes you pin with /pin-note for the whole session and sends them to the model again, word for word, after each compaction and /clear. Off until /pin-note on.                                                                                                                                                                                                                                                  | L0    |
| [git-commit](plugins/git-commit)             | Ships a commit skill and holds every Bash git commit to it: a commit the skill did not open, a blanket git add, a signature trailer, a secret, an ignored path, or a push or branch change nobody asked for is stopped before git runs.                                                                                                                                                                                   | L2    |
| [probe-runner](plugins/probe-runner)         | For mod development: runs a live check of plugins in a fresh Claude Code session in tmux, types the steps one by one, collects the pane and the transcript, then deletes the temp directory, its transcripts and the inline store files.                                                                                                                                                                                  | L3    |
| [self-command](plugins/self-command)         | For mod development: lets the model run a slash command in its own session, such as /reload-plugins after a plugin update, and read the output as the next prompt.                                                                                                                                                                                                                                                        | L2    |

probe-runner and self-command are development tools: they were written to build and live-check the mods of this repository, and each README opens with a warning. Install them on a development machine while you work on mods, and disable them when you do not.

Seven of these mods hold their findings open and share one setting, `/<mod> mode note | deny`: config-parse, env-sync, i18n-watch, lockfile-sync, dep-sentinel, sql-concat-watch and action-pin. In `note` mode, the default, a finding only reaches the model and the transcript. In `deny` mode the mod also stops `git commit`, `git push` and `git merge` while one of its findings stands, and says which. Before it stops a command it measures its own findings again, so a finding the model fixed opens the gate itself. Each mod holds its own gate, so the first one with a finding stops the command and the next speaks at the following attempt. There is no bypass: only the person turns a gate off, with `/<mod> mode note`.

## Layout

```
.claude-plugin/marketplace.json   marketplace manifest, one entry per mod
plugins/<mod>/                    one directory per mod
  .claude-plugin/plugin.json      plugin manifest
  hooks/hooks.json                names the module: "modules": ["./register.ts"]
  hooks/register.ts               exports register(on, options); register.tsx in a mod that draws
  hooks/<pure>.ts                 parsers, text builders and state types, with no $
  types/index.d.ts                a noun or tool input the mod declares, when it has one
  skills/<name>/SKILL.md          a skill the mod ships (git-commit)
  daemon/                         a long-lived Node process the hooks reach over a Unix socket (sage-memory)
  tests/register.test.ts          tests with claude-code/testing
  Makefile, package.json          make install, lint, validate, test, check
  eslint.config.js, tsconfig.json lint with a complexity limit of 10, editor types
  README.md                       validator output and threat model
  README.tr.md                    the same README in Turkish, kept in step with it
templates/mod/                    the template that make new-mod copies
```

## Development

```sh
make new-mod NAME=my-mod DESC='One sentence about what it does.'
make validate
make test
```

Load a mod for one session:

```sh
claude --plugin-dir plugins/<mod>
```

Run the checks of one mod from its directory:

```sh
cd plugins/<mod>
make install
make check
```

`make check` runs eslint (complexity limit 10), `claude plugin validate --strict` and `claude plugin test`. The strict validator type-checks `hooks/` and `tests/` against the types of the installed Claude Code build. The root `make validate` also type-checks the mods that declare `dependencies`, which the validator skips, in a temporary copy (`scripts/validate-dependents.sh`).

## License

MIT. See `LICENSE`.
