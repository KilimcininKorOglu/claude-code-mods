# sql-concat-watch

![](.claude-plugin/icon.png)

The model writes `` db.query(`SELECT * FROM users WHERE id = ${id}`) ``, the query works in the test, and an SQL injection hole goes into the code. This mod tells the model when an edit builds SQL by joining strings instead of passing query parameters. The note comes with the Edit's result and names each line, so the model rewrites the query in the same turn. By default nothing is stopped; in `deny` mode a commit, a push and a merge stop while a file still joins SQL.

## What it does

1. The mod hooks the Edit and Write tools. After a successful call on a source file (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.py`, `.php`, `.go`, `.rb`, `.java`, `.kt`, `.cs`, `.rs`), it compares the file with what it held before the call and takes the places the call added. So an edit that changes one line of a query over several lines counts, and so does one that takes the `sql` tag off a template. What the file held before is not reported. An edit the tool held for a review instead of writing it is not read.
2. A place counts when a string holds SQL and joins a value into it. The mod reads each string whole, from its first quote to its last joined piece, also over several lines:

   | SQL                                                                                                                              | Joins                                                                                     |
   |----------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------|
   | `SELECT … FROM`, `INSERT INTO`, `UPDATE … SET`, `DELETE FROM`, `WHERE`, `VALUES (`, `ORDER BY`, `GROUP BY`, `JOIN` in upper case | `"…" + x` and `"…" + x + "…"` (JS, Java, Go, C#, Kotlin)                                  |
   | `select *` or `select a, b from`, `insert into t (`, `delete from t where`, `update t set a =` in any case                       | Python f-strings, `%` and `.format(`                                                      |
   |                                                                                                                                  | PHP `"… $var"`, `"…" . $var` and heredoc, Kotlin `"… $var"`                               |
   |                                                                                                                                  | C# `$"… {x}"` and `$@"… {x}"`, Ruby `"… #{x}"` and heredoc                                |
   |                                                                                                                                  | `fmt.Sprintf(`, `sprintf(`, `String.format(`, `string.Format(`, `.formatted(`, `format!(` |
   |                                                                                                                                  | a template literal with `${…}`                                                            |

   A template literal whose tag passes the values as parameters is left alone, also with a type argument: `` sql`…` ``, `` sql<User[]>`…` ``, `` Prisma.sql`…` ``, `` prisma.$queryRaw`…` ``, `` $executeRaw`…` ``. `$queryRawUnsafe` is not such a tag. Comments, docstrings, SQL inside another string, a value joined beside the query (`["%" + q + "%"]` for a `LIKE ?`) and English prose (`"select a file from the list: " + name`) do not count.

   What stands before the joined piece in the SQL decides what it is. After a comparison, `LIKE`, `LIMIT`, `VALUES (` or an open quote it is a value, and a parameter can replace it. Anywhere else in a whole statement it is a name or a clause (a table, a column, a condition), and no parameter can replace it. The mod tells the model about a name once and opens no finding for it, so it stops no commit and you read nothing:

       sql-concat-watch: this edit joins a name, a clause or a list into SQL: src/db.ts:14. No query parameter can replace a name or a clause: choose it from names fixed in the code, never from outside input. A list must hold placeholders (?, ?), never the values.

   A list held in one variable (`IN ($ids)`) can hold the values or their placeholders. It is a value when a call whose name starts with `query` or `exec` (`execute`, `executeQuery`) runs the query as its only argument (`$conn->query("… IN ($ids)")`), because no parameters go with it. With `prepare`, with parameters beside the query or bound right after the call (`.all(ids)`, `.bind(ids)`), or with the query written to a variable first, the model is told once as above.

   A constant in upper case (`TABLE`, `self::TABLE`), two literals chosen by a condition (`isUp ? 'ASC' : 'DESC'`) and a list of placeholders (`IN (${placeholders})`) are neither.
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
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone), $.fs.read (via fileText, textBefore), $.fs.stat (via landedPath), $.process.run (via isCommittable, shownRootOf), $.session.root (via notesFor, shownRootOf), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L2, it runs git to find the repository root.

    1. Reads:    the text of each Edit and Write call; the Bash command text; a source file before each Edit and Write and after each Edit, to compare the two, and the real path of its directory; each open file again while a finding stands
    2. Runs:     git rev-parse --show-toplevel, once at the session's start to show paths against the repository root, and once in the directory of each open file before a guarded git command in deny mode
    3. Sends:    a note to the model after an edit that joins a value, a name or a clause into SQL, one more with the next prompt while a finding stands, and one line to the transcript; nothing leaves the machine
    4. Persists: in $.store, the on/off setting and the mode
    5. Hostile input: the edited text is only matched by regular expressions and printed as file:line, never run

## Limits

- The mod reads strings and what is joined to them; it does not run or type-check the code. A piece added in a statement of its own is judged by its own text: `q += " WHERE id = " + id` counts, `q += id` does not. Pieces joined by a method (`StringBuilder.append`, `.concat(`) and a value joined in front of the first string (`x + " FROM t"`) are not seen.
- A line that already stood in the file is named again when the edit adds a second line with the same text.
- A list in one variable that holds outside values is a hole that stops no commit when the query is written to a variable first or built by a format call. The model is told once.
- The mod does not know where a value comes from. A number made safe by a cast (`(int) $id`), a `LIMIT` from a constant in lower case and a value a function already quoted count too, because a parameter can stand there. In `deny` mode they stop a commit until the model passes them as parameters.
- A table name, a column name or a clause that comes from outside input is a hole too, and it stops no commit. The model is told once, and the choice of a fixed list is its own.
- A subquery held in a variable (`IN ($subquery)`) counts as a value too in a `query` or `exec` call without parameters. Write the subquery into the string.
- A list of placeholders is told by its name (`placeholders`, `marks`, a joined `ph`) or by the literal it is built from (`'?'`, `` `$${i}` ``). The name counts only where a list can stand: after a comparison only a variable whose name ends in `placeholder` or `placeholders` passes, and between quotes none does. A parameter wrapped by a call (`sprintf($cast, ':id')`) is no value. Under another name, a joined list (`IN (" + strings.Join(parts, ",") + ")`) counts as values.
- When the file cannot be read before or after the edit, the edit is measured by its own text alone, so a change of one line inside a longer query can be missed.
- An expression longer than 1000 characters and values nested deeper than 20 levels are not read to their end. After more than 20 quotes that never close, the rest of the file is not read. `.mts` and `.cts` files are not read.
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
