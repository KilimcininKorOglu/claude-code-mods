# i18n-watch

![](.claude-plugin/icon.png)

The model adds `t('checkout.total')` to a component, and the key exists in no locale file, or in English only. The page then shows the raw key, or English on the Turkish page, and nobody notices until a user does. This mod tells the model when an edit uses translation keys that one or more locale files lack. The note comes with the Edit's result, so the model adds the keys in the same turn. By default nothing is stopped; in `deny` mode a commit, a push and a merge stop while a key is missing.

## What it does

1. The mod hooks the Edit and Write tools. After a successful call on a source file (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.vue`, `.svelte`, `.astro`, `.php`, `.py`, `.rb`, `.erb`, `.haml`, `.slim`), it reads the translation calls the edit added: those in `new_string` that `old_string` does not have, or every call of a Write.
2. The calls read are `t`, `$t`, `i18n.t`, `__`, `trans`, `trans_choice`, `@lang`, `_`, `gettext` and `ngettext` with a quoted first argument, also after `this.`, `vm.`, `i18n.`, `$i18n.`, `I18n.` and `i18n.global.`. A variable argument, a template literal and a Rails lazy key (`t('.title')`) are skipped.
3. It reads the locale files under these directories of the session directory, skipping `node_modules`: `locales`, `lang`, `i18n`, `translations`, `locale`, `config/locales`, `resources/lang`, `src/locales`, `src/i18n`, `public/locales`. It reads at most 4 levels deep and 200 locale files, and does not read a file over 2 MB; a file left unread this way, whether too deep, past the count or too big, is named so the scan is known partial, and its language is left out of the missing check, because a key might sit in the part that was not read; a scan limit the person cannot lift thus never reads a key missing or holds a finding open, which only a read failure, repairable by the person, does (item 7). A directory a scan limit skips with no language segment in its path leaves every language out, not one. A key that stops being flagged only because an excluded language's unread file might hold it closes as `no longer reported missing`, never as a gained key. The session directory is the one the session started in, so neither a Bash `cd` nor a hooks reload after it moves it. The edited file is named against the git repository the session started in, so a session opened in `apps/web` names a file of `apps/api` as `apps/api/x.ts`. Outside a git repository the file is named against the session directory. A git that does not run at the session start (not installed, or cut at its time limit) also falls back to the session directory, and you read `git did not run, so files are shown against <directory>: <reason>` once. That root comes from the directory the session started in too.

   | Format | Example path | Keys |
   |---|---|---|
   | JSON (i18next, vue-i18n, Laravel) | `locales/tr.json`, `locales/tr/checkout.json`, `lang/tr.json` | nested keys as dotted paths; `item_one` also defines `item` |
   | PHP array (Laravel) | `lang/tr/messages.php` | `messages.key`, nested arrays as dotted paths |
   | YAML (Rails, Symfony) | `config/locales/tr.yml`, `translations/messages.tr.yaml` | dotted paths; a Rails top key (`tr:`) is left out |
   | gettext | `locale/tr/LC_MESSAGES/django.po` | each `msgid` |

   The language comes from a directory (`tr/`, `en-US/`) or from the file name (`tr.json`, `messages.tr.yaml`). A key in a namespace file also counts as `ns.key` and `ns:key`.
4. A key is missing when a language lacks it, or when no language has it. Each key is named with the line it is called on, so you can open it. The model reads this note after the Edit's result:

       i18n-watch: this edit uses translation keys the locale files lack: checkout.total:42 (missing in tr, de) · checkout.vat:58 (missing in every locale). Add them to each locale file.

   At most 10 keys are named, the rest counted. Only the keys this edit added are reported; a key reported before stays in the finding without being said again.
5. At the same moment one line reaches the transcript, so you see what the model was told. The line holds the file and its keys, without the instruction. The file is named because the model saw the edit and you did not:

       i18n-watch: keys src/Cart.vue uses that the locale files lack: checkout.total:42 (missing in tr, de) · checkout.vat:58 (missing in every locale)

   The note and the line are separate channels: the model never reads the line, and you never read the note.
6. While the [sidebar](../sidebar) is open, those keys go there instead, as an entry in its stream: the file first, then one line per key, with the key red, its line number faint, `every locale` red and a list of some locales yellow. The transcript stays clean. The entry stays until newer ones push it off the pane. With the sidebar closed, or without that mod installed, the transcript line is written as above.

7. A finding is never a remembered answer. The keys it holds are a claim, and every measure reads the source file from disk again and drops the keys it no longer calls. So a finding closes two ways, measured after each Edit and Write, at the end of each main-loop turn, and before a guarded git command:

   - every locale gained the keys;
   - the code stopped calling them, because the edit deleted the string, replaced it with another one or moved it to another file. A file that is gone closes its finding too.

   The entry is cleared and a green one says which of the two it was:

       i18n-watch: every locale now has the keys src/Cart.vue lacked: checkout.total · checkout.vat
       i18n-watch: index.php no longer uses: Unauthorized Access

   With the sidebar closed the same text is one transcript line. The model reads nothing of this: the finding closed by its own work, so a note would only repeat what it just did. A file that is there and cannot be read keeps its finding, because an unread file proves nothing. The same holds for a locale file that is there and cannot be read or parsed: while one is unread, no key counts as added, so only a key the code stopped calling leaves the finding, and the note and the deny text name the unread files.

8. A finding the model did not close is measured again at the end of each main-loop turn, and what is left reaches the model as one note with its next prompt:

       i18n-watch: 1 file(s) still use translation keys the locale files lack: index.php (Unauthorized Access:42). Add the keys to every locale file, or take the calls out.

   One note per turn, not one per prompt. A finding the turn's end could not measure (the settings could not be read) stays open, and its note still reaches the model with your next prompt. A turn that ends while the mod is off owes no note. Without this the finding would be said once, at the edit, and then stand in the pane while the model forgot it. You read nothing new: the pane already carries the same finding.

9. In `deny` mode the mod also stops `git commit`, `git push` and `git merge` while a file still uses keys the locale files lack. Before it stops one it measures every finding again, so a commit that added the keys, or one that took the calls out, opens the gate by itself. It stops every commit, push and merge alike: also `git add x && git commit`, a `--dry-run` or a `--help`, and a git call written in quotes or after a backslash (`bash -c "git push"`, `\git commit`). Telling those apart means reading the command as the shell would, and quotes, backquotes and backslashes each turned such a call into a real commit. A gate that cannot measure, for example because the store cannot be read, stops the command too:

        stopped: the gate could not measure the files that lack translation keys (<reason>). Run the command again; there is no way around this gate.

   There is no bypass; only you turn the gate off, with `/i18n-watch mode note`. `note` mode is the default and stops nothing, but it measures the findings at a git command all the same, so a settled one does not stay in the pane.

The locale files are read at the first edit of a turn that needs them, and again after an Edit or Write of a locale file. A project without these directories gets nothing. A locale file that cannot be read or parsed is skipped, keeps every finding open as item 7 says, and is logged once until a different error comes. A step of the mod that fails (the session start, an edit's check, the turn end, a prompt) lets the event go on as it would without the mod, and one line names the step, for example `the turn end step failed, ...` or `the edit was not checked: ...`, once until it fails another way.

In the live check the model added `t('cart.total')` to a file of a project with `locales/en.json` and `locales/tr.json`, read the note after the Edit, and quoted it word for word.

## Command

    /i18n-watch                 on or off, the mode, and the files still missing keys
    /i18n-watch on | off        on by default
    /i18n-watch mode note       note only; the default
    /i18n-watch mode deny       a commit, a push and a merge also stop while a key is missing

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install i18n-watch@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=i18n-watch}, turn.start, tool.call{tool=Bash}, turn.complete, prompt.submit, tool.call{tool=Edit}, tool.call{tool=Write}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isDir, usedNow), $.fs.list (via walkLocales), $.fs.read (via loadCatalog, usedNow), $.fs.stat (via isDir), $.process.run (via shownRootOf), $.session.root (via rootOf, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via logOnce, toPerson)

Reach L2: it runs git once at the session's start.

    1. Reads:    the text of each Edit and Write call; the Bash command text; each reported source file again; the locale directories under the session directory and their files
    2. Runs:     git rev-parse --show-toplevel once at the session's start, read-only, by argv, to name files against the repository root; nothing at an edit, the turn's end or the gate
    3. Sends:    a note to the model after an edit that uses missing keys, one more with the next prompt while a finding stands, and one line to the transcript; nothing leaves the machine
    4. Persists: in $.store, the on/off setting and the mode; the locale keys live in memory for one turn
    5. Hostile input: locale files are only parsed as data (JSON.parse and line regexes), never run; PHP files are not executed

## Limits

- Only the locale directories under the session directory are read. A monorepo whose locales sit in `apps/web/src/locales` is not seen when the session starts at the repository root.
- A Laravel PHP file is read line by line, not run: an array opened and closed on one line, a computed key and an `include`d array are not seen.
- YAML is read by indent. Anchors, aliases and flow mappings (`{a: b}`) are not followed.
- A key built at run time (`t(name)`, `` t(`a.${b}`) ``) is not checked.
- A language code is two letters with an optional region or script (`tr`, `pt_BR`, `zh-Hant`); a three-letter code such as `fil` is not recognised.
- A key the edit only moves (it was in `old_string` too) is not checked, and neither is an edit through Bash.
- The `deny` mode has no bypass. When a finding cannot be fixed, you turn the gate off with `/i18n-watch mode note`.
- The gate reads the command as text, three ways (as written, with quotes and backslashes removed, and each quoted run as a command of its own). A name the shell builds at run time (`$g commit`, `$(...)`), a script and a git alias (`git ci`) are not seen and pass the gate.
- While a locale file is unread, a new key that only that file lacks is not reported, because the mod cannot see that file's keys. The keys a finding already held stay open until the file is repaired.
- A finding is closed by the calls the file makes, not by the locale files' own use. A key the code stopped calling is dropped from the finding even when the locale files still lack it, because nothing calls it any more.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
