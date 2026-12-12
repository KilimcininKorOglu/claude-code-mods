# prompt-deck

![](.claude-plugin/icon.png)

You type the same short prompts again and again every day: "go on", "commit it", "run the tests". This mod learns the short prompts you send often in this project, and draws them, with the ones you pin by hand, in the band above the prompt. A digit key sends one at once.

## What it does

1. Each prompt you type, or send through Remote Control, is counted: trimmed, one line, 1 to 80 characters, not a slash command. A notification, a peer message, a schedule or another plugin's prompt is not counted.
2. `/prompt-deck add <text>` pins a prompt by hand. A pinned prompt is drawn first, in the order it was added, and the counts never push it off the band. It has no length limit and is kept per project, like the counts. Up to 5 prompts are pinned, because the band holds 5. `/prompt-deck remove <n>` unpins one.
3. A prompt reaches the band after 3 uses. The band draws the 5 most used, the latest first on a tie, as `1: commitle  2: devam et ...`, each label cut to its share of the width.
4. With the prompt box empty, a digit key sends that prompt at once. A click, or ctrl+x tab and Enter, sends it too. A press counts as one more use.
5. The band is not drawn while a survey holds it, while a turn runs, or while an agent's transcript is in view.
6. The counts and the pinned prompts live in the plugin store, one deck per project, shared by every session of it. The project is the git top level of the directory the session started in, else that directory, so a Bash `cd` does not move the deck; the deck is keyed by that full path, so two checkouts named `app` keep two decks; the status names the project by its last path part. At most 200 prompts are kept per project; the least used and oldest go first.

A press sends the prompt with `$.prompt.submit({ text, asUser: true })`: the model reads it as your own words, without the `The prompt-deck plugin sent a message:` frame a plugin prompt carries. The pane labels it `Prompt from the prompt-deck plugin`. It waits for the session to be idle. A prompt that holds `&& /<name>` goes out as written, because a submitted prompt is no command's arguments. A prompt the engine drops or refuses is reported with one line.

In the live check a pinned `Yalnız tamam kelimesini yaz.` appeared as `1: Yalnız tamam kelimesini yaz.`, the `1` key sent it, the transcript held it as a plain user line, and the model answered `tamam`.

## Command

    /prompt-deck                on or off, the project, and its prompts with their uses
    /prompt-deck list           the same
    /prompt-deck add <text>     pin a prompt of your own, drawn before the counted ones
    /prompt-deck remove <n>     forget the prompt at place n of the list, pinned or counted
    /prompt-deck clear          forget every prompt
    /prompt-deck on | off       on by default; off keeps the counts

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install prompt-deck@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.tsx hooks: session.start, command.run{command=prompt-deck}, prompt.submit, ui.render{component=AbovePrompt} (default matcher key: plugin)
    ❯ ./register.tsx calls: $.clock.after (via sendPrompt), $.clock.now (via countUse), $.command.register, $.process.run (via resolveRoot), $.prompt.submit (via sendPrompt), $.session.root (via resolveRoot), $.store.get (via countUse, loadDeck), $.store.set (via saveCounts, savePins, setEnabled), $.ui.invalidate, $.ui.log, $.ui.resolve

Reach L2, runs git and drives Claude: a press submits a prompt.

    1. Reads:    the text and origin of each submitted prompt; the directory the session started in
    2. Runs:     git rev-parse --show-toplevel, once per session, to find the project's root
    3. Sends:    a stored prompt as a user turn, as the person's own words, only on the person's press; nothing leaves the machine
    4. Persists: in $.store, per project, up to 200 short prompts with their use counts and last use time, up to 5 pinned prompts, and the on/off setting
    5. Hostile input: only prompts from the composer or Remote Control are counted, and every /prompt-deck command runs only from the composer or Remote Control, so a notification, a peer, a schedule or another plugin cannot pin, toggle, clear or read the deck; a corrupt stored deck drops every bad entry, so a broken value or a slash command cannot reach the band

## Limits

- A prompt longer than 80 characters or over several lines is never counted. `/prompt-deck add` takes any length on one line.
- The band is drawn on the terminal only, because the engine raises `AbovePrompt` there only.
- Two prompts that differ only in case or punctuation count apart.
- The on/off setting is one setting for every project.
- Every `/prompt-deck` command runs only from your own hand (the composer or Remote Control); one reached through slash-chain or self-command is refused.
- When git cannot run at all, the deck is keyed under the session directory and the mod reports it once per failure; a directory that is simply not a git repository uses the session directory with no report.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
