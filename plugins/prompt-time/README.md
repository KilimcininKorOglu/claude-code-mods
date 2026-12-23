# prompt-time

![](.claude-plugin/icon.png)

The transcript shows no time: when you scroll back through a long session you cannot tell when a message was sent or how long the model worked on it. This mod draws a time in a dim line under each of your messages and under each text block of the model's replies in the transcript. A resumed session shows the times of its old messages too.

## What it shows

A message or reply block from today shows the time alone. An older one shows the date too, in the local time zone. When the day changes in an open session, the rows of the day before take their date with the next message or reply:

    ❯ Say one word, then run date, then say one more word.
    22:24
    ⏺ Start.
    22:24
    ⏺ Bash(date)
      ⎿  Fri Sep 18 22:24:28 +03 2026
    ⏺ Done.
    22:24

    ❯ Summarize the log.
    17.09.2026 21:58

The line is display only. The stored message does not change, and nothing reaches the model, so the mod costs no tokens and does not touch the prompt cache.

## How it knows the time

- **Your message.** `prompt.submit` records the clock and the text of the prompt. A `UserMessage` row with the same text takes that time: first the row that enters and the preview in the queue, then the stored message. So a message you queue while a turn runs shows when you sent it, not when the model got it. A prompt another hook dropped is never drawn, so its time reaches no row.
- **A reply block.** `session.append` names each row of the conversation as the engine stores it, before the row is drawn, with the `uuid` the row is drawn under. The block shows the time of that event. In a live check it came within 0.1 seconds of the timestamp the transcript stores for the block. A row whose text no prompt had, such as the notice of a finished background task, takes its time the same way.
- **A resumed session.** At startup, resume, `/branch` and a hooks reload, the mod reads the session transcript and maps the `uuid` of every message row to its `timestamp`. The rows drawn before the read ended are drawn again with `$.ui.invalidate`. The transcript of a session started with `--fork-session` is written with its first message, so its earlier messages get their time at the first reply.

The transcript is read from its end back to its start, in pieces of 4 MiB, because one `$.fs.read` answers no more. After a compaction a resume shows only the messages the compaction kept and the newer ones, so the read ends at the oldest kept one. It never goes back more than 64 MiB. Of 651 transcripts, the largest 1.7 GiB, 597 needed one piece and none more than 20 MiB; 20 MiB took 0.2 seconds, on a timer that does not hold up the start.

`/clear` forgets the known times, because the cleared messages leave the screen.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install prompt-time@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

Load it from a local checkout for one session:

    claude --plugin-dir plugins/prompt-time

## After installing

Restart Claude Code, or run `/reload-plugins` in an open session. The mod reads the transcript then, so the earlier messages get their time too.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.tsx hooks: session.start, classic.SessionStart, prompt.submit, session.append{door=prompt|delivery|response}, ui.render{component=UserMessage}, ui.render{component=AssistantMessage}
    ❯ ./register.tsx calls: $.clock.after, $.clock.now (via look, stamped), $.fs.exists (via loadTranscript), $.fs.read (via readTranscript), $.fs.stat (via readTranscript), $.session.info (via loadTranscript), $.ui.invalidate (via loadTranscript, look), $.ui.log (via loadTranscript), $.ui.resolve (via stamped)

Reach L1, reads the transcript.

    1. Reads:    the size of the session's own transcript file, then up to its last 64 MiB at startup (at the first reply when the file is new), resume, /branch and a hooks reload, and of each row only the type, uuid and timestamp and, on a compaction row, the id of the oldest kept message; the text of each submitted prompt and of each drawn user row, to match the two; the id of each stored message row; the clock
    2. Runs:     nothing; no process, no fork; the transcript is read on a timer
    3. Sends:    nothing; no network call and nothing to the model
    4. Persists: nothing; the times and the prompt texts live in memory and end with the session
    5. Hostile input: a transcript line that is not JSON is counted and skipped, a row without a string uuid or a parseable timestamp is skipped, a transcript without line ends is read no further than 64 MiB; the drawn label is built from numbers only

## Limits

- A message that waited in the queue until the turn before it ended shows, after a resume, when its own turn began. The transcript stores that time for it, while the open session shows when you sent it. A message the model got in the middle of a turn keeps its send time in both.
- A prompt's time is matched by text. When you queue the same text twice, both rows show the time of the second one.
- A transcript that cannot be read leaves the earlier messages without a time, and one line in the transcript says why. New messages get their time as usual.
- A thinking block shows no time. Claude Code has no `ui.render` site for thinking, only for the text blocks of a reply (`AssistantMessage`).
- The time is the local time of the machine that runs Claude Code.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
