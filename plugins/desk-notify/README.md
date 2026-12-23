# desk-notify

![](.claude-plugin/icon.png)

You leave a session working in one window and switch to another. Meanwhile the model asks you a question, waits for your plan approval or your permission for a command, or finishes its turn, and nothing tells you. This mod sends a desktop notification at those moments, so none of them waits unseen.

## What it does

1. When the model asks you with `AskUserQuestion`, it sends `Question awaiting your answer` once the question has waited one second.
2. When the model puts up a plan with `ExitPlanMode`, it sends `Plan awaiting your approval` once the approval has waited one second. A question or a plan that a hook refuses within that second sends nothing.
3. When a tool call waits at the permission prompt, such as a Bash command you have to approve, it sends `Tool call awaiting your permission` once the prompt has waited one second. An answer within that second sends nothing. A subagent's tool call counts too, because you answer that prompt as well. The notification does not name the command.
4. When a main-loop turn ends (`Stop`), it sends `Turn finished`. When a Stop hook sends the model back to work, the turn has not ended, so the notification comes once, at its real end. A subagent's end is `SubagentStop` and sends nothing.
5. When an API error ends a turn (`StopFailure`), it sends `Turn failed` with the first line of the error, cut at 60 characters and without its markdown marks; if there is no error text, the turn's last words stand in.
6. Every notification carries the subtitle `Claude Code` and the project name: the primary repository (in a git worktree too), else the git root, else the directory the session started in. Git is asked from that directory, so neither a shell `cd` nor a hooks reload after it renames it.

The notification command returns at once and is killed after 5 seconds, so a hung notification daemon holds up no tool call:

| Desktop | Command                                                              |
|---------|----------------------------------------------------------------------|
| macOS   | `osascript -e 'display notification ...'`                            |
| Linux   | `notify-send <title> <subtitle and body>` (it has no subtitle field) |
| Windows | a PowerShell toast, which never waits on a click                     |

The desktop is read once per session: `OS=Windows_NT` means Windows, otherwise `uname -s` names `Darwin` or `Linux`. On any other system the mod says so once and sends nothing. A notification command that fails or is missing is reported once as a transcript line, until a different failure replaces it.

A step that fails is told once as a transcript line and does not silence the session. When `uname` fails, the next notification reads the desktop again. When git fails, the notification names the folder and the next one asks git again. When the settings cannot be read, the last ones hold.

In the live check on macOS, a question and a plan each sent one notification one second after the call. A Bash command that waited for approval sent one, and a command that needed none sent none. A turn that a Stop hook kept going twice sent one, and a turn stopped with Escape sent none.

## Command

    /desk-notify                        the desktop and each event's setting (also /desk-notify status)
    /desk-notify ask on | off           a question that waits for your answer
    /desk-notify plan on | off          a plan that waits for your approval
    /desk-notify permission on | off    a tool call that waits for your permission
    /desk-notify stop on | off          a turn that ended or failed

Each event is on by default and its setting is kept across sessions. There is no bare `on` or `off`: you turn events on and off one at a time. With all four off the mod runs nothing and writes nothing. If `ask`, `plan` and `stop` were all off before the update that added `permission`, `permission` stays off too until you turn it on.

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install desk-notify@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. On macOS, if no notification shows up, check System Settings > Notifications for the app that `osascript` notifications appear under. On Linux, install `notify-send` (`libnotify`).
3. Remove any hook of your own that already sends these notifications, or each event will notify twice.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=desk-notify}, tool.call{tool=/"^AskUserQuestion$"/}, tool.call{tool=/"^ExitPlanMode$"/}, session.state, classic.Stop, classic.StopFailure
    ❯ ./register.ts calls: $.clock.after (via notifyLater), $.command.register, $.env.get (via readDesktop), $.process.run (via gitOut, runNotice, unameOut), $.session.root (via readProject), $.session.surfaces (via isOnScreen), $.store.get (via readSettings), $.store.set (via runCommand), $.ui.log (via reportOnce, tellOnce)
    ❯ ./register.ts env reads: OS

Reach L2: it runs processes.

    1. Reads:    the OS variable, the question and plan calls, what the session waits for and where it is drawn, and a failed turn's error text and last assistant message
    2. Runs:     uname -s and two git rev-parse calls once per session, and again after one that failed; one osascript, notify-send or powershell.exe per notification
    3. Sends:    a desktop notification with a fixed title, the project name and, for a failed turn, 60 characters of the error; nothing to the model and nothing off the machine
    4. Persists: in $.store, the on/off setting of each event
    5. Hostile input: control characters in the project name and the error text become spaces; both are escaped for the AppleScript string literal, reach the PowerShell script only as base64 (UTF-16LE) with the script itself run through -EncodedCommand, and pass to notify-send as one argv entry, so none of them can run a command

## Limits

- The macOS notification has no icon of its own, because `display notification` takes no icon argument.
- Of the prompts that are no tool call, such as an open dialog, a sandbox request or a request from a background worker, none sends a notification.
- A turn you stop with Escape sends nothing, because it raises no `Stop`.
- The mod does not see a plugin that runs before it and keeps the turn going, so `Turn finished` can come early there.
- A session that is drawn nowhere, such as a `claude -p` run, sends none, because nobody sits in front of it. A session in an app counts as drawn once the app has attached to it.
- The Linux and Windows commands and a session in an app have not been measured live.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
