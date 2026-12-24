---
name: memory-optimize
description: Consolidate, verify and prune sage-memory notes. Reads every active note of the chosen scope (global = rules for every project, project = the open session's project), merges notes on the same topic, anchors each rule to the moment it is needed (trigger, glob), names reminder hooks a note replaces, fixes notes that the disk disproves, deletes duplicates of CLAUDE.md, import junk and one-off incident logs, and asks about notes that contradict CLAUDE.md and, on the global scope, global notes that belong to one project or are a learned fact rather than a rule for every project.
metadata:
  author: KilimcininKorOglu
  version: "1.7.2"
  category: memory
argument-hint: "[global | project | all]  (default: project)"
disable-model-invocation: true
---

Optimize the sage-memory notes of this scope: $ARGUMENTS (empty means `project`; `all` means `global` then `project`).

Apply the changes directly. Do not show a plan for approval first. Every deleted note stays recoverable with `mcp__sage-memory__recover` for 90 days, and every superseded note for good, so the store is never at risk. Read every note yourself; do not delegate the reading or the grouping to another agent, because each merge or delete decision needs the full note text.

## 1. Locate the store and count

The stores live in `$CLAUDE_CONFIG_DIR/sage-memory`, or `~/.claude/sage-memory` when `CLAUDE_CONFIG_DIR` is not set; `<stores>` below means that directory.

- Global scope: `<stores>/global.db`, rows with `scope='global'`.
- Project scope: the directory under `<stores>/` whose `project.json` root equals the directory the session started in (or its git root; a Bash `cd` does not change it). When a store's root is a folder above it, other than the home directory or a folder above home, the outermost such store is the session's store instead, if that folder is a git repository or holds at most 10 stores below it. Find them with:
  `cd "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sage-memory" && for f in */project.json; do jq -r --arg d "${f%/project.json}" '"\($d) \(.root // .path)"' "$f"; done`
  The store file is `<dir>/sage.db`.
- Count before you change anything and keep the numbers for the report:
  `sqlite3 -readonly <db> "SELECT scope,status,count(*) FROM memories GROUP BY 1,2;"`

## 2. Read every active note

Prefer `mcp__sage-memory__gather` (statuses `["active"]`, `includeRelations: false`). It persists large pages to a file and can cut the JSON in the middle, so keep the page `limit` near 40 and follow `nextCursor`. If a page file does not parse with `jq`, read the store read-only instead (this depends on the plugin's internal schema, so use it only as the fallback):

```
sqlite3 -readonly <db> "SELECT id||' {'||coalesce(json_extract(data,'$.sources[0].path'),'session')||'} '||replace(text,char(10),' ') FROM memories WHERE status='active' AND scope='<scope>' ORDER BY coalesce(json_extract(data,'$.anchors[0].path'),tags,''),created_at,id;" > /tmp/mo-notes.txt
```

Split the export by source file when it passes about 50 KB, and read each part with the Read tool. Read all parts before you write anything.

## 3. Classify every note

Put each note in exactly one class:

1. **Duplicate of the instruction files.** The rule or fact already stands in an instruction file every session already reads: `~/.claude/CLAUDE.md` and every file it imports with an `@path` line (follow the imports of the imported files too), every `~/.claude/rules/*.md`, and, for project scope, the project's `CLAUDE.md` and `AGENTS.md` with their imports. Read all of them before you classify. Delete it. If the note states an older or weaker version of the rule (for example "say not verified" or "fix only small issues"), delete it as outdated and say so in the reason.
2. **Contradicts the instruction files.** The note demands the opposite of a CLAUDE.md rule (for example "no command until the user writes devam" against "Keep working"). Keep it and ask with AskUserQuestion: one question per conflict, the note ID and the CLAUDE.md rule named, the recommended option first. Act on the answers in the same run.
3. **Stale.** It names a path, tool, plugin, version, device or setting. Check the claim on disk (`ls`, `command -v`, `jq` on settings files, `--version`, `gh issue view`, `diskutil list external` and so on). If the subject is gone, delete the note with the measured fact in the reason. If the fact changed, write the current fact into the merged note and record the check date.
4. **Junk.** Import artifacts (bare headings, old chat questions, fragments of assistant replies), one-off samples or measurements with no lasting use, progress or WIP text, and meta notes about the memory system itself. Delete it.
5. **Durable and unique.** Keep it as it is, or merge it (next step).
6. **Fails the global bar (global scope only).** A `global` note whose text is about one project only (it names a specific repository, path or project), or states a fact learned or concluded rather than a rule the person stated for every project, does not meet the global bar. Decide by the text, never by `source`, because the person's own rules may carry `source` session. List every such note and ask once with AskUserQuestion, the recommended option delete, each option naming the note ID and a one-line reason. When a note is about the current project and can take a file or directory anchor, offer to move it to `project` scope (`mcp__sage-memory__update` with `scope: 'project'`) instead; a note about another project cannot be moved from here, so it is deleted or left. A scope-change `update` cannot also supersede or delete in the same call, and a moved note needs a file or directory anchor. A merge of such a note with another global note keeps global scope, so handle the global bar before the merge step. Act on the answers in the same run.

## 4. Merge by topic

- A note holds at most 250 characters, spaces and punctuation included; sage-memory refuses a longer text. Keep one subject in one note, and split it into several notes only when its facts do not fit 250 characters.
- Group durable notes that share one topic (one tool, device, service, incident cause or rule area). Remove the repeats inside the group, then write the group as one note of at most 250 characters with `mcp__sage-memory__remember`, holding every fact of that subject and naming the subject (the tool, file or feature) instead of "it"; split a subject into more than one note only when its facts do not fit 250 characters. The first note passes every old ID in `supersedes`; sage-memory marks them superseded. `remember` takes no `distinct` field and answers in one of three ways: `Saved as <id>` (a new note); `Added to memory <old>, which is now <new>` (it joined a stored note; check with `sqlite3` that every ID you passed in `supersedes` is now `superseded`, and pass the missing ones with `update` on `<new>`); `Not saved: memory <id> already states this` (nothing was written; call `update` on `<id>` with the new text, anchors and `supersedes`).
- A note longer than 250 characters that is already in the store is split the same way: its facts become notes of at most 250 characters, and the first passes its ID in `supersedes`.
- Keep the same scope as the originals. Write the text in English, in plain sentences, with exact paths, commands and numbers. Keep the durable lesson of an incident (cause, fix, how to detect it) and drop the timeline.
- Write the fact or rule itself. Leave out the day it was written or decided, and who decided or said it (no person's name, no "the user wants", no "Decision:" label), because the record keeps both and every reminder shows them. Keep a date that is part of the fact, such as a deadline or a release day.
- When two notes disagree, keep the newer verified fact, or measure it now.
- Set importance on the remember tool's scale: 0.9 or more when breaking it causes damage, 0.6 by default, 0.3 when it is rarely needed. Importance 0.9 or more makes a note protected from the automatic jobs (triage and the curator never retire it), so use it only for a rule that must never be removed without the person.
- A note that already covers its group well can be rewritten with `mcp__sage-memory__update` (pass `supersedes` for the absorbed IDs) instead of a new note, if its new text stays within 250 characters.
- Before you write, check that every ID in `supersedes` came from the active list, so no ID is lost or invented.
- Find the near-duplicates the reading missed: with embeddings set up (`/sage-memory setup`), call `mcp__sage-memory__close_pairs` and review each returned pair for a repack. It never merges and pairs only notes of the same scope, audience and owner whose meaning is very close, so it catches near-paraphrases but misses facets that only loosely overlap; it adds to the anchor- and tag-sorted reading, it does not replace it. Resolve every cluster you name as overlapping in this run; never defer it to a later pass or report it as remaining.

## 5. Anchor each kept rule to the moment it is needed

A note reaches the model only when something brings it. A `global` note without a trigger goes once per context with the global rules; a `project` note goes only when ranking picks it, once per context. A note with a `file`, `symbol` or `command` anchor also goes, once per context, with the result of a Bash command that names that file or runs that command, so give a fact about one command the `command` anchor (`{type: command, command: 'make test'}`). A rule that must hold at a given moment needs an anchor for that moment. For every kept or merged note, ask "when must the model see this?" and set its anchors with `mcp__sage-memory__update` (`anchors` replaces the list, so pass the old anchors too):

| The rule holds                                                   | Anchor                                                                                 |
|------------------------------------------------------------------|----------------------------------------------------------------------------------------|
| in every reply (language, tone, reporting)                       | `{type: trigger, on: prompt}`                                                          |
| for every file of a kind (`*_test.go`, migrations)               | `{type: glob, pattern: '**/*_test.go'}`                                                |
| while files of a folder are written, not read                    | `{type: trigger, on: tool, tools: 'Write\|Edit\|MultiEdit', pattern: 'dir/**'}`        |
| when a tool kind runs (git, deploy)                              | `{type: trigger, on: tool, tools: 'Bash'}` plus the `command` anchor if one command    |
| only when a call's own text breaks it (a banned command or text) | `{type: trigger, on: tool, tools: 'Bash', match: '<regex>'}`                           |
| after a failed call (root cause first)                           | `{type: trigger, on: tool_error}`                                                      |
| when one function is edited                                      | `{type: trigger, on: tool, tools: 'Edit\|Write', pattern: '<file>', symbol: '<name>'}` |
| for every subagent                                               | `{type: trigger, on: subagent}`                                                        |
| once at each context start                                       | `{type: trigger, on: session}`                                                         |

- `tools`, `pattern` and `symbol` go only with `on: tool` or `on: tool_error`, and all conditions of one anchor must hold; several anchors on a note are alternatives. A `tools` regex holds at most 4 repeats (`*`, `+`, `{n}`) and repeats no group; sage-memory refuses any other.
- `match` goes only with `on: tool`: a regex without flags, at most 200 characters and 12 repeats, on a Bash command or on each text an edit writes or replaces (one field at a time, so `$` ends one field). A trigger with a `match` comes with no tool result: the call it matches is refused once with the note, and the same call runs on its retry. Write the pattern for the broken form alone (`(^|[|;&(]\s*)e?grep\b`, not every command that holds the word), because each false match costs one refused call. No pattern finds a space at the end of an Edit's `new_string`, because Claude Code removes it before the check reads the call. A note whose every trigger has a `match` stays in the global block.
- A triggered note comes at every match, outside every budget, and leaves the global block. Give a trigger to every rule that must hold at that moment every time; a fact the model looks up stays untriggered.
- A `global` note already reaches the model in the global block: at each context start, after a compaction and in every subagent. Decide each note's trigger from its content, never from a count: a rule about every reply or every step (the reply language, the user's orders are final, never stop before the work is done) gets `on: prompt` alone, because a prompt trigger already rides every turn and adding `on: tool` repeats it after every tool call; a rule about one tool, command or file kind gets only that narrower trigger of the table (a git rule: `on: tool, tools: 'Bash'`; a file-write rule: `tools: 'Write|Edit|MultiEdit'`), and with a `match` when the call's own text shows the rule broken (an `rg` rule: `tools: 'Bash'` with a `match` for `grep` at a command position), so it stops that call and rides no other; a rule about one topic or device (CallKit, Ghidra, a server) stays in the global block with no trigger. A note about one project does not belong in the global store at all (class 6 of step 3).
- Write a decision line for every kept note into `/tmp/mo-anchors.txt` before you set anchors: `<id> <trigger kind or global or none> <one-line reason>`. Every kept note has exactly one line; step 8 checks the file.
- When more than 10 notes would get an `on: tool` trigger without a `match`, ask with AskUserQuestion before you set them, because each one is sent after every tool call.
- Also check the anchors already set: a `pattern` that matches no file (`git ls-files` in the project root), a `symbol` no file holds, and a `tools` regex that names no tool are fixed or removed.

## 6. Find hooks the notes replace

Read the `hooks` of `~/.claude/settings.json` and of the project's `.claude/settings.json` and `.claude/settings.local.json`. A hook whose command only prints a reminder text (an `echo` of `additionalContext`, or a script that prints a fixed rule) is replaced by a triggered note: make sure a note states the same rule with the trigger of that hook's event (UserPromptSubmit → `prompt`, PostToolUse → `tool`, PostToolUseFailure → `tool_error`, SubagentStart → `subagent`, SessionStart → `session`, a file matcher → `pattern`). List each such hook in the report with the note that replaces it. Do not edit settings files: removing a hook is the user's call.

## 7. Delete the rest

Call `mcp__sage-memory__delete` with `force: true` and a one-line reason for every note in classes 1-4 that was not superseded. Run independent deletes in parallel batches.

## 8. Verify

- Count again with the same `sqlite3` query and compare it with step 1.
- List the remaining active IDs with a short text prefix and confirm that every one belongs to the keep set or is a new merged note. Delete or merge any leftover.
- Check that no active note is longer than 250 characters: `sqlite3 -readonly <db> "SELECT count(*) FROM memories WHERE status='active' AND length(text)>250;"` answers 0.
- Count the triggered notes: `sqlite3 -readonly <db> "SELECT count(*) FROM memories WHERE status='active' AND data LIKE '%\"type\":\"trigger\"%';"` and compare it with the trigger lines of `/tmp/mo-anchors.txt`; the two numbers are equal.
- Check that every active note has exactly one line in `/tmp/mo-anchors.txt`; a note without a line was skipped, so decide it now.
- Check the rules against this run's own work: every rule a note states that the run broke (an unmeasured number, a skipped note, a missing trigger) is fixed in the same pass, not reported as open.
- No known overlap is left active: if two active notes still state the same fact, merge them now. The run does not end with an overlap it names, and it never defers one to a later pass.
- Leave the temporary export files under `/tmp`; never remove them with `rm`.

## 9. Report (in the language the instruction files ask for, else the language of the conversation)

Start with the active count before and after. Then list:

- the merged groups (topic and how many notes each absorbed);
- the delete classes with counts;
- every stale fact you corrected, with the measurement that disproved it;
- the conflicts you asked about and the answers applied;
- the global notes that failed the global bar, with the action taken (deleted, moved to the project, or kept);
- the anchors set per trigger kind (event and note count), and the anchors fixed or removed;
- every reminder hook a note now replaces, with the note ID;
- anything only the user can do (for example rotating a leaked secret that a note records);
- that deleted notes stay recoverable with `mcp__sage-memory__recover` for 90 days, and superseded notes for good.

The report names no later or separate pass and no "remaining semantic scan": every overlap this run found is resolved in it. A note the run could not decide is named with the one reason it could not, not parked for later.
