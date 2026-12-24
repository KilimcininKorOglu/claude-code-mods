# sql-concat-watch

![](.claude-plugin/icon.png)

The model writes `` db.query(`SELECT * FROM users WHERE id = ${id}`) ``, the query works in the test, and an SQL injection hole goes into the code. This mod tells the model when an edit builds SQL by joining strings instead of passing query parameters. The note comes with the Edit's result and names each line, so the model rewrites the query in the same turn. By default nothing is stopped; in `deny` mode a commit, a push and a merge stop while a file still joins SQL.

## What it does

1. The mod hooks the Edit and Write tools. After a successful call on a source file (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.py`, `.php`, `.go`, `.rb`, `.java`, `.kt`, `.cs`, `.rs`), it reads the lines the edit added: those of `new_string` that `old_string` does not have, or every line of a Write. An edit the tool held for a review instead of writing it is not read.
2. A line counts when it holds SQL and joins a value into it:

   | SQL                                                                                                                            | Joins                                                   |
   |--------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------|
   | `SELECT … FROM`, `INSERT INTO`, `UPDATE … SET`, `DELETE FROM`, `WHERE`, `VALUES`, `ORDER BY`, `GROUP BY`, `JOIN` in upper case | `"…" + x` and `x + "…"` (JS, Java, Go, C#, Kotlin)      |
   | `select *` or `select a, b from`, `insert into t (`, `delete from t where`, `update t set a =` in any case                     | Python f-strings, `%` and `.format(`                    |
   |                                                                                                                                | PHP `"… $var"` and `"…" . $var`, Kotlin `"… $var"`      |
   |                                                                                                                                | C# `$"… {x}"`, Ruby `"… #{x}"`                          |
   |                                                                                                                                | `fmt.Sprintf(`, `String.format(`, `format!(`            |
   |                                                                                                                                | a template literal with `${…}`, also over several lines |

   A template literal whose tag passes the values as parameters is left alone, also with a type argument: `` sql`…` ``, `` sql<User[]>`…` ``, `` Prisma.sql`…` ``, `` prisma.$queryRaw`…` ``, `` $executeRaw`…` ``. `$queryRawUnsafe` is not such a tag. Comment lines and English prose (`"select a file from the list: " + name`) do not count.
3. The model reads this note after the Edit's result:

       sql-concat-watch: this edit builds SQL from strings: src/db.ts:14 · src/db.ts:22. Pass values as query parameters (?, $1, :name) instead of joining them into the SQL text.

   The line number comes from the file after the edit; a Write is numbered from its own content. At most 8 places are named, the rest counted. When the file cannot be read, the path stands without a line and the error is said once for that file. The path is written against the git repository the session started in when the file is inside it, so a session opened in `web/` names a file of `api/` as `api/db.ts`. Outside a git repository it is written against the directory the session started in. That root comes from the directory the session started in, so neither a Bash `cd` nor a hooks reload after it moves it. The file's directory is resolved to its real path first, so `/tmp/x/db.ts` and `/private/tmp/x/db.ts` are one file with one finding.
4. At the same moment one line reaches the transcript, so you see what the model was told. The line holds the places alone, without the instruction:

       sql-concat-watch: SQL built from strings: src/db.ts:14 · src/db.ts:22

   The note and the line are separate channels: the model never reads the line, and you never read the note.
5. While the [sidebar](../sidebar) is open, those places go there instead, one red line each, as an entry in its stream, and the transcript stays clean; the places past the eighth are one faint count. The entry stays until newer ones push it off the pane. With the sidebar closed, or without that mod installed, the transcript line is written as above. A failed step of the mod goes the same way, as one yellow line.

6. A finding stays open until the file no longer holds those lines. The mod reads each open file again after every later Edit or Write, at the end of each main-loop turn, and before a guarded git command in `deny` mode; a file whose lines are all gone closes. A line counts as gone when it no longer builds SQL from strings: taken out, rewritten with parameters, or commented out. A file that keeps some of its lines stays open with only those, at the line numbers they stand on now; the record is replaced by what the file holds, never joined with what it held before. A file that is no longer there closes too, because it holds no line any more; a file that is there and cannot be read keeps its finding, because an unread file proves nothing. A green entry says so:

       sql-concat-watch: the SQL built from strings is gone from src/db.ts: src/db.ts:14 · src/db.ts:22

   With the sidebar closed the same text is one transcript line. The model reads nothing of this: it rewrote the query itself.

7. A finding the model did not close is measured again at the end of each main-loop turn, and what is left reaches the model as one note with its next prompt:

       sql-concat-watch: 2 place(s) still build SQL from strings: src/db.ts:14 · src/db.ts:22. Pass the values as query parameters (?, $1, :name), or take the lines out.

   One note per turn, not one per prompt. A note whose prompt another mod dropped goes with the prompt after it. Without this the finding would be said once, at the edit, and then stand in the pane while the model forgot it. You read nothing new: the pane already carries the same finding.

8. In `deny` mode the mod also stops `git commit`, `git push` and `git merge` while a file still builds SQL from strings, also a call that only asks git (`--dry-run`, `-h`, `--help`). Before it stops one it reads each open file again, so a file the model fixed opens the gate itself. Every commit stops, whatever files it holds, because a command can stage a file after any read of the index (`git add src/db.ts && git commit`). A file that lies in no git repository, such as a scratch file under `/tmp`, can be in no commit and stops none. There is no bypass; only you turn the gate off, with `/sql-concat-watch mode note`. `note` mode is the default and stops nothing.

In the live check the model put `` db.query(`SELECT * FROM users WHERE id = ${id}`) `` into a file with one Edit, read the note naming `src/users.ts:3`, and named the parameterized form in its answer.

## Command

    /sql-concat-watch                 on or off, the mode, and how many files still join SQL
    /sql-concat-watch on | off        on by default
    /sql-concat-watch mode note       note only; the default
    /sql-concat-watch mode deny       a commit, a push and a merge also stop while a file joins SQL

`off` and `mode` work only when you run them, in the terminal or over Remote Control. A run from another plugin or an automated caller is refused, because the model can start one and the gate holds the model. The status and `on` answer every caller.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install sql-concat-watch@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=sql-concat-watch}, turn.complete, prompt.submit, tool.call{tool=Bash}, tool.call{tool=Edit}, tool.call{tool=Write}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone), $.fs.read (via fileText), $.fs.stat (via landedPath), $.process.run (via isCommittable, shownRootOf), $.session.root (via noteFor, shownRootOf), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L2, it runs git to find the repository root.

    1. Reads:    the text of each Edit and Write call; the Bash command text; the edited file after an Edit that joins SQL, for the line numbers, and the real path of its directory; each open file again while a finding stands
    2. Runs:     git rev-parse --show-toplevel, once at the session's start to show paths against the repository root, and once in the directory of each open file before a guarded git command in deny mode
    3. Sends:    a note to the model after an edit that joins SQL, one more with the next prompt while a finding stands, and one line to the transcript; nothing leaves the machine
    4. Persists: in $.store, the on/off setting and the mode
    5. Hostile input: the edited text is only matched by regular expressions and printed as file:line, never run

## Limits

- The check is line by line with regular expressions, not a parser. Outside a template literal, the SQL and the joined value must stand on one line; inside one, a `SELECT` and its `FROM` must share a line unless the text also holds another form of the table above, such as `WHERE`. A Python `f"""…"""` over several lines, a heredoc, a string that spans lines, a `+` or `%` that starts the next line, and a `fmt.Sprintf(`, `String.format(` or `format!(` whose string starts on the next line are not seen. PHP's `sprintf(` and C#'s `string.Format(` and `$@"…"` are not seen either.
- An Edit is read by its own text, so one that changes a single line inside a template literal (`WHERE id = ${id}`) is not seen. A query built in a variable over several statements (`q = "SELECT …"; q += id`) is not seen.
- Any join on a line that holds SQL counts. A safe line is reported too when it joins a value beside the query (`["%" + q + "%"]` for a `LIKE ?`), when it is SQL text inside another string, a block comment or a docstring, or when a comment follows the code on the line.
- A value joined where a parameter cannot stand, a table or column name or a list of placeholders (`IN (${placeholders})`), is reported too, and in `deny` mode it stops a commit like any other finding. Only you can open the gate then, with `/sql-concat-watch mode note`.
- A query builder call (`knex.raw`, `DB::raw`, `whereRaw`) with a joined string is seen only when the string itself holds SQL keywords.
- An edit through Bash is not checked.
- A finding closes when the reported lines are gone from the file, also when they were moved to another one. An Edit or Write that puts them there opens a finding on that file; a Bash command that moves them opens none.
- An open finding outlives `/clear`, a resume and a fork, because the file still holds the lines; a hooks reload and a new process forget it until the next edit that adds such a line.
- The `deny` mode has no bypass. When a finding cannot be fixed, you turn the gate off with `/sql-concat-watch mode note`.
- While a finding stands in `deny` mode, no commit, push or merge runs, even one that does not hold the file or only asks git. Telling those apart means reading the command as the shell would, and braces, globs, `$X`, backquotes and backslashes each turned such a command into a real commit.
- A gate that fails (an error, or its hook runs out of time) stops the command in `deny` mode with `stopped: the gate could not measure the open files (<reason>)` while a finding is open; running the command again measures again. A gate that runs out of time after it closed the last open finding lets the command run, because no finding is left to stop it for. When git does not say whether a repository holds an open file, the file counts and you read one line about it.
- A step of the mod that fails (the session start, the check after an edit, the turn end, the note with a prompt) does not take the edit, the answer or the prompt with it. You read one line that names the step (`the edit was not checked: <reason>`); the same failure again writes no new line. A turn end that cannot measure keeps the open findings and their note for the next prompt.
- A git that does not run at the session's start (not installed, or cut at its time limit) leaves files shown against the session's directory, and you read `git did not run, so files are shown against <directory>: <reason>` once. A directory git names no repository for is no failure and writes no line. While the mod is off it writes no failure line at all.
- The gate reads the command text only, so it does not see a name the shell builds while it runs (`$g commit`, `$(...)`, `eval` of built text), a script file, or a git alias (`git ci`).

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
