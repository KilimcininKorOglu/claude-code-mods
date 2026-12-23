#!/usr/bin/env python3
"""Stands in for `claude` in probe_test.py: draws the prompt box, answers each line, and leaves what a session leaves.

It draws what Claude Code draws: a box of two rules, a question under one rule with no box. A burst of more than
400 keys becomes a paste, as in Claude Code, where 330 typed at once stayed a command and 900 did not.
"""

from __future__ import annotations

import json
import os
import re
import signal
import sys
import termios
import time
import tty
from pathlib import Path

CONFIG = Path(os.environ["CLAUDE_CONFIG_DIR"])
STORE = CONFIG / "plugins" / "store" / "mod_inline-stub.json"
RULE = "─" * 60
QUESTION = f"{RULE}\n Bash command\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n esc to cancel\n"
TABLE = "┌───────┐\n  │ Elma  │\n  └───────┘"


def log(entry: dict) -> None:
    with (CONFIG / "stub.log").open("a") as f:
        f.write(json.dumps(entry) + "\n")


def leave_traces() -> Path:
    """Writes the files a session and the mods in it name after the start directory; answers the transcript."""
    name = Path.cwd().name
    transcript = CONFIG / "projects" / re.sub(r"[^A-Za-z0-9]", "-", os.getcwd()) / f"session-of-{name}.jsonl"
    plans = CONFIG / "plans"
    for path in (CONFIG / "sidebar" / f"{name}-2026-01-01.log", CONFIG / "sage-memory" / f"{name}-abc" / "sage.db", Path.home() / ".cli-tweaks" / "memory" / name / "MEMORY.md", plans / f"plan-of-{name}.md", plans / f"{transcript.stem}-drafts" / "plan.md", CONFIG / "session-env" / transcript.stem / "hook.sh", transcript):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"type": "system", "slug": f"plan-of-{name}"}) + "\n")
    STORE.write_text("probe")
    return transcript


def hang_up(*_: object) -> None:
    """The real claude writes its files as it exits; here that outlasts the time a stopped script has left."""
    time.sleep(2.5)
    leave_traces()
    os._exit(0)


def draw(text: str) -> None:
    sys.stdout.write(("\x1b[2J\x1b[H" + text).replace("\n", "\r\n"))
    sys.stdout.flush()


def box(shown: str, typed: str = "") -> str:
    return f"{shown}\n{RULE}\n❯ {typed}\n{RULE}\n  ? for shortcuts\n"


def read_line(shown: str) -> str:
    typed = ""
    while True:
        keys = os.read(0, 65536).decode(errors="ignore")
        if keys in ("\r", "\n"):
            return typed
        typed += "[Pasted text]" if len(keys) > 400 else keys
        draw(box(shown, typed))


def session() -> None:
    had_store = STORE.exists()
    transcript = leave_traces()
    log({"argv": sys.argv[1:], "env": sorted(os.environ), "store": had_store})
    signal.signal(signal.SIGHUP, hang_up)
    tty.setraw(0, termios.TCSANOW)
    shown = "ready"
    while True:
        draw(box(shown))
        line = read_line(shown)
        entries = [{"type": "user", "message": {"content": line}}, {"type": "api-request-blob", "message": {"content": [{"type": "text", "text": "account mail"}]}}]
        with transcript.open("a") as f:
            f.write("".join(json.dumps(e) + "\n" for e in entries))
        if line == "/exit":
            # The real one leaves its last frame on the screen, the box with the command in it included.
            sys.stdout.write("\r\ngoodbye\r\n")
            return
        if line == "ask":
            draw(QUESTION)
            os.read(0, 1024)
        shown = f"⏺ answer to {line[:40]} ({len(line)})\n  the footer says esc to interrupt while it works\n  {TABLE}"


if sys.argv[1] == "purge":
    log({"purge": sys.argv[2:]})
    if "STUB_PURGE_FAILS" in os.environ:
        sys.exit("the config file is locked")
else:
    session()
