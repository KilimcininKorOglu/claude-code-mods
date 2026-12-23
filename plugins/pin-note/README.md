# pin-note

![](.claude-plugin/icon.png)

You tell the model early on "ask before every push", and after a compaction the summary has dropped the sentence or reworded it into something weaker; after `/clear` it is gone for good. This mod keeps the notes you pin with `/pin-note` for the whole session, and sends them to the model again, word for word, after each compaction and `/clear`.

## What it does

1. `/pin-note <note>` pins a note. The model reads it at once, in the command's answer:

       pin-note: pinned note 1, kept for this session and sent to you again after each compaction and /clear:
       ask before every push

2. After a compaction, and after `/clear`, the notes go into the model's new context through a `SessionStart` hook, as one numbered list, each note as you typed it. Three lines above the list tell the model where the notes come from: you pinned them yourself with `/pin-note`, then the conversation was compacted or you ran `/clear`, and the pin-note plugin you turned on hands them back. Without those lines the model at times took a note for an injected instruction and did not follow it. One line tells you:

       pin-note: sent 1 pinned note(s) again after the compaction

3. The notes belong to the session. They are kept in `$.store` under the session's id, so a reloaded module, a resumed session and a second window on the same conversation find them again. `/clear` and `/branch` start a new session, and the notes go with it. A note you pin or drop in a branch leaves the original conversation's notes as they are.
4. Nothing is sent at a session's start, at a resume or right after a `/branch`, because the conversation there still holds the notes as you pinned them.

Measured in live sessions with the `sonnet` model: after `/compact` the note reached the model's context, and after `/clear` the model, asked whether a note was pinned, wrote it word for word. A note that asked for one word at the end of every reply was pinned, then `/clear` and a new question followed, 20 times for each text: with the earlier one-line text the model refused the note 4 times, calling it injected; with the current text it followed the note all 20 times.

## Command

    /pin-note                  on or off, and the pinned notes, numbered
    /pin-note on | off         off by default; off keeps the notes and sends none
    /pin-note <note>           pins a note; the text is kept as typed, several lines too
    /pin-note drop <n>         takes note n out

While the mod is off, `/pin-note <note>` and `drop` are refused. `on`, `off` and `drop <n>` are the only command words, so a note may start with `drop` when no number alone follows it. Every `/pin-note` works only from your own hand: a `/pin-note` you type, or one you send over Remote Control. A run by another plugin or an automated caller is refused for every word (a note, `drop`, `on`, `off` or the bare list), so it can neither read nor toggle nor change the notes, because they go to the model as your own instructions.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install pin-note@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Run `/pin-note on`.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=pin-note}, classic.SessionStart
    ❯ ./register.ts calls: $.command.register, $.session.id, $.store.get (via isOn, loadPins), $.store.set (via addPin, dropPin, pinsAt, runCommand), $.ui.log

Reach L0, no network, no files, no processes.

    1. Reads:        the notes you pin, and the session's id
    2. Runs:         nothing
    3. Sends:        nothing off the machine; the notes go into the model's context as you typed them
    4. Persists:     the on/off setting and each session's notes in $.store
    5. Hostile input: only a /pin-note you run yourself works; one from another plugin or an automated caller is refused for every subcommand, so it cannot read, toggle or change the notes and the model reads only your own text

## Limits

- The notes are sent again only at a compaction and at `/clear`. A note you want gone from the context must be dropped and the context compacted, because a note the model already read stays in the conversation.
- Every session's notes stay in `$.store` under its id; nothing deletes the notes of an old session.
- There is no limit on the number or length of notes, and every note goes into the context after each compaction.
- A `/clear` or `/branch` made while the mod is off takes no notes along. They stay with the conversation you left, and a resume of it finds them.
- A process started with `--fork-session` has a new session id and does not tell the mod which conversation it came from. It starts with no pinned notes; pin them again there.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
