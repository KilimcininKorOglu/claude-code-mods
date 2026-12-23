#!/usr/bin/env python3
"""Run a live check of Claude Code plugins in a fresh session inside tmux, then remove what it left behind.

The session starts in a new git repository under /private/tmp with only the given plugin directories
(`--setting-sources project`, so the person's own plugins and hooks stay out). Each step is typed into
the prompt once the previous one has finished. The report on stdout holds the pane's final text, the
session's transcript condensed, and what was deleted.
"""

from __future__ import annotations

import argparse
import contextlib
import fcntl
import glob
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import IO, Iterator

CONFIG = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
PROJECTS = CONFIG / "projects"
STORE = CONFIG / "plugins" / "store"


def temp_base() -> Path:
    """Where the probe's repository goes: /private/tmp on macOS, the system temp directory elsewhere.

    The real path matters, because Claude Code names a transcript directory after the real path of the
    session's start directory.
    """
    mac = Path("/private/tmp")
    return mac if mac.is_dir() else Path(tempfile.gettempdir()).resolve()


TRUST_TEXT = "trust this folder"
BUSY_TEXT = "esc to interrupt"
MAX_TEXT = 600
LOOK_S = 3.0
# Claude Code reads a long burst of keys as a paste, and a pasted slash command is a prompt.
CHUNK = 200
# The engine ends the script at 600 s with no report, so it stops itself before that.
DEADLINE_S = 540.0
# What names the calling session. The probe is a session of its own, not a child of that one.
PARENT_ENV = (
    "CLAUDECODE", "CLAUDE_CODE_BRIDGE_SESSION_ID", "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS",
    "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_SESSION_ID", "CLAUDE_EFFORT", "CLAUDE_PID",
)


def tmux(*args: str) -> str:
    return subprocess.run(["tmux", *args], capture_output=True, text=True, check=False).stdout


def capture(session: str, history: int = 0) -> str:
    args = ["capture-pane", "-p", "-t", session]
    if history > 0:
        args += ["-S", f"-{history}"]
    return tmux(*args)


def has_ended(session: str) -> bool:
    """Whether the probe's claude has exited; `remain-on-exit` keeps its last screen."""
    return tmux("display-message", "-p", "-t", session, "#{pane_dead}").strip() != "0"


def prompt_box(pane: str) -> tuple[str, str] | None:
    """The first line in the prompt box and what stands under the box, or None while no box shows.

    The box is what the last two rules enclose; a question or a menu draws one rule and no box.
    """
    lines = pane.splitlines()
    rules = [i for i, line in enumerate(lines) if line.startswith("─")]
    if len(rules) < 2 or not lines[rules[-2] + 1].startswith("❯"):
        return None
    return lines[rules[-2] + 1][1:].split("│")[0].strip(), "\n".join(lines[rules[-1] + 1:])


def is_idle(pane: str) -> bool:
    box = prompt_box(pane)
    return box is not None and BUSY_TEXT not in box[1]


def wait_ready(session: str, timeout: float) -> None:
    """Waits for the prompt box, answering the folder trust question on the way."""
    end = time.time() + timeout
    while time.time() < end:
        pane = capture(session)
        if has_ended(session):
            raise RuntimeError("claude ended before it showed its prompt")
        if TRUST_TEXT in pane:
            tmux("send-keys", "-t", session, "Down", "Enter")
        elif is_idle(pane):
            return
        time.sleep(1)
    raise RuntimeError(f"the session did not show its prompt in {timeout:.0f}s")


def submit(session: str, text: str) -> None:
    """Types one step and presses Enter until the box empties: a completion menu can take the first press."""
    for i in range(0, len(text), CHUNK):
        tmux("send-keys", "-t", session, "-l", "--", text[i:i + CHUNK])
        time.sleep(0.3)
    for _ in range(4):
        time.sleep(1.5)
        tmux("send-keys", "-t", session, "C-m")
        time.sleep(1.5)
        box = prompt_box(capture(session))
        # The last frame of a claude that ended still shows the box with the step in it.
        if has_ended(session) or box is None or box[0] == "" or not text.startswith(box[0][:20]):
            return
    raise RuntimeError(f"the step stayed in the prompt box: {text}")


def wait_done(session: str, timeout: float) -> str | None:
    """Waits until the pane is idle and unchanged between two looks; answers what stopped the wait instead, if anything did."""
    end = time.time() + timeout
    last = ""
    same = 0
    time.sleep(LOOK_S)
    while time.time() < end:
        pane = capture(session)
        same = same + 1 if pane == last else 0
        if has_ended(session):
            return "claude ended in the step"
        if same >= 1 and is_idle(pane):
            return None
        if same >= 3 and prompt_box(pane) is None:
            return "a question or a menu waits for an answer after the step"
        last = pane
        time.sleep(LOOK_S)
    return f"the step did not finish in {timeout:.0f}s"


def pane_text(pane: str) -> str:
    """The pane without its empty lines, also those that hold only the docked sidebar's border."""
    return "\n".join(line.rstrip() for line in pane.splitlines() if line.strip(" │") != "")


def short(text: str) -> str:
    flat = text.strip()
    return flat if len(flat) <= MAX_TEXT else f"{flat[:MAX_TEXT]}…"


def block_lines(kind: str, block: dict) -> list[str]:
    btype = block.get("type")
    if btype == "text":
        return [f"{kind}: {short(block.get('text', ''))}"]
    if btype == "tool_use":
        return [f"tool_use {block.get('name')}: {short(json.dumps(block.get('input'), ensure_ascii=False))}"]
    if btype == "tool_result":
        return [f"tool_result: {short(str(block.get('content')))}"]
    return []


def message_lines(kind: str, content: object) -> list[str]:
    if isinstance(content, str) and kind == "user":
        return [f"user: {short(content)}"]
    if isinstance(content, list):
        return [line for block in content for line in block_lines(kind, block)]
    return []


def entry_lines(entry: dict) -> list[str]:
    kind = entry.get("type")
    if kind == "system" and entry.get("content"):
        return [f"system: {short(str(entry['content']))}"]
    if kind == "attachment":
        # Only what a hook added; the engine's own attachments (tool lists, prompt snapshots) are the same in every probe.
        attachment = entry["attachment"]
        if attachment.get("type") != "hook_additional_context":
            return []
        return [f"hook context ({attachment.get('hookName')}): {short(chr(10).join(attachment.get('content', [])))}"]
    # An `api-request-blob` entry holds the messages of a request once more, the account's email with them.
    if kind in ("user", "assistant"):
        return message_lines(kind, (entry.get("message") or {}).get("content"))
    return []


def entries_of(encoded: str) -> Iterator[tuple[Path, dict]]:
    """Each transcript entry of the probe's sessions, oldest session first."""
    files = sorted((f for d in PROJECTS.glob(f"{encoded}*") for f in d.glob("*.jsonl")), key=lambda f: f.stat().st_mtime)
    for f in files:
        for raw in f.read_text().splitlines():
            try:
                entry = json.loads(raw)
            except json.JSONDecodeError:
                # The last line of a session that was killed can be cut.
                continue
            if isinstance(entry, dict):
                yield f, entry


def transcript_text(encoded: str) -> str:
    lines: list[str] = []
    shown: Path | None = None
    for f, entry in entries_of(encoded):
        if f != shown:
            shown = f
            lines.append(f"### {f.name}")
        lines += entry_lines(entry)
    return "\n".join(lines) if lines else "no transcript was written"


def is_running(pid: int) -> bool:
    return subprocess.run(["ps", "-p", str(pid)], capture_output=True, check=False).returncode == 0


def stop_session(session: str, pid: int) -> None:
    """Ends the probe's claude and waits for it: it writes its transcript as it exits, which would bring a deleted directory back."""
    tmux("kill-session", "-t", session)
    for _ in range(30):
        if not is_running(pid):
            return
        time.sleep(0.5)
    with contextlib.suppress(ProcessLookupError):
        os.kill(pid, signal.SIGKILL)


def plugin_name(directory: str) -> str:
    try:
        return str(json.loads((Path(directory) / ".claude-plugin" / "plugin.json").read_text())["name"])
    except (OSError, ValueError, KeyError, TypeError) as err:
        raise RuntimeError(f"no plugin name in {directory}/.claude-plugin/plugin.json: {err!r}") from err


def store_files(name: str, suffix: str = "") -> list[Path]:
    return list(STORE.glob(f"{glob.escape(name)}_inline-*.json{suffix}"))


def put_back(name: str) -> list[str]:
    """Deletes the store file the probe wrote and gives the one set aside its name back."""
    lines = [delete(f) for f in store_files(name)]
    for f in store_files(name, ".probe"):
        f.rename(f.with_suffix(""))
    return lines


def lock_store(name: str) -> IO[str]:
    """Takes a plugin's store for this probe: every `--plugin-dir` session of a plugin shares one file."""
    STORE.mkdir(parents=True, exist_ok=True)
    path = STORE / f"{name}.probe-lock"
    while True:
        lock = path.open("w")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as err:
            raise RuntimeError(f"another probe of {name} is running; run this one when it has ended") from err
        # The probe before this one deletes the file as it lets go, so the lock may be on a deleted file.
        if path.exists() and path.stat().st_ino == os.fstat(lock.fileno()).st_ino:
            return lock


def lock_stores(names: list[str]) -> list[IO[str]]:
    """Takes the store of every plugin of the probe, or of none."""
    locks: list[IO[str]] = []
    try:
        for name in names:
            locks.append(lock_store(name))
    except RuntimeError:
        for lock in locks:
            Path(lock.name).unlink()
        raise
    return locks


def set_aside(name: str) -> None:
    """Lets the probe start with no stored settings, and keeps the ones there are for `put_back`."""
    if store_files(name, ".probe"):
        # A probe that was killed before its cleanup left them.
        put_back(name)
    for f in store_files(name):
        f.rename(f"{f}.probe")


def delete(path: Path) -> str:
    try:
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        else:
            path.unlink()
    except OSError as err:
        return f"could not delete {path}: {err}"
    return str(path)


def purge(workdir: str) -> str:
    """Has Claude Code forget the directory: its entry in the config file, the typed prompts, transcripts and file history."""
    try:
        r = subprocess.run(["claude", "purge", "-y", workdir], stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False, cwd=temp_base(), timeout=60)
    except (OSError, subprocess.TimeoutExpired) as err:
        return f"claude purge {workdir} failed: {err}"
    said = (r.stderr.strip() or r.stdout.strip())
    if r.returncode == 0 or "No Claude Code project data found" in said:
        return f"what Claude Code kept about {workdir} (claude purge ran)"
    return f"claude purge {workdir} failed (exit {r.returncode}): {said}"


def left_paths(name: str, encoded: str) -> list[Path]:
    """What the session and the plugins under test name after the probe's directory."""
    entries = list(entries_of(encoded))
    sessions = {transcript.stem for transcript, _ in entries}
    left = {CONFIG / "plans" / f"{Path(entry['slug']).name}.md" for _, entry in entries if isinstance(entry.get("slug"), str)}
    left |= {CONFIG / "plans" / f"{s}-drafts" for s in sessions} | {CONFIG / "session-env" / s for s in sessions}
    return [
        *(p for p in sorted(left) if p.exists()),
        *(temp_base() / f"claude-{os.getuid()}").glob(f"{encoded}*"),
        *(CONFIG / "sidebar").glob(f"{name}-*"),
        *(CONFIG / "sage-memory").glob(f"{name}-*"),
        *(Path.home() / ".cli-tweaks" / "memory").glob(name),
    ]


def clean(workdir: Path, pid: int, names: list[str]) -> list[str]:
    """Ends the session and removes what it left; answers a line for each thing removed or not removed."""
    encoded = encoded_path(workdir)
    if pid > 0:
        stop_session(workdir.name, pid)
    left = left_paths(workdir.name, encoded)
    lines = [delete(p) for p in [workdir, *left]]
    lines.append(purge(str(workdir)))
    lines += [delete(p) for p in PROJECTS.glob(f"{encoded}*")]
    for name in names:
        lines += put_back(name)
        (STORE / f"{name}.probe-lock").unlink(missing_ok=True)
    return lines


def encoded_path(workdir: Path) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", str(workdir))


def clean_apart(workdir: Path, pid: int, names: list[str], locks: list[IO[str]]) -> str:
    """Runs the cleanup in a process session of its own: the engine kills a script two seconds after it asked it to end.

    The child inherits the store locks, so they hold until it is done, also when this process is gone.
    """
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    argv = [sys.executable, __file__, "--clean", json.dumps([str(workdir), pid, names])]
    r = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False, start_new_session=True, pass_fds=[lock.fileno() for lock in locks])
    return r.stdout.strip()


def run_steps(session: str, args: argparse.Namespace, end: float) -> list[str]:
    """Types each step once the one before has finished; answers why it stopped early, if it did."""
    try:
        wait_ready(session, 60)
        for step in args.step:
            text = " ".join(step.split())
            left = end - time.time()
            if left <= 0:
                return [f"stopped after {DEADLINE_S:.0f}s, before the step: {text}"]
            submit(session, text)
            stopped_by = wait_done(session, min(args.step_timeout, left))
            if stopped_by is not None:
                return [f"{stopped_by}: {text}"]
    except RuntimeError as err:
        return [str(err)]
    return []


def start_session(workdir: Path, args: argparse.Namespace, names: list[str]) -> int:
    """Starts claude in tmux, by argv and with no shell; answers its process id."""
    command = ["env", *(word for name in PARENT_ENV for word in ("-u", name))]
    if "CLAUDE_CONFIG_DIR" in os.environ:
        # A tmux server that already runs gives the pane its own environment, not this one.
        command.append(f"CLAUDE_CONFIG_DIR={os.environ['CLAUDE_CONFIG_DIR']}")
    command += ["claude", "--setting-sources", "project", "--model", args.model]
    if "sidebar" in names:
        # The pane needs the fullscreen renderer, and a session with restricted settings refuses `/tui fullscreen`.
        command += ["--settings", '{"tui":"fullscreen"}']
    for d in args.plugin_dir:
        command += ["--plugin-dir", d]
    session = workdir.name
    r = subprocess.run(
        ["tmux", "new-session", "-d", "-s", session, "-x", "200", "-y", "50", "-c", str(workdir), *command, ";", "set-option", "-t", session, "remain-on-exit", "on"],
        capture_output=True, text=True, check=False,
    )
    pid = tmux("display-message", "-p", "-t", session, "#{pane_pid}").strip()
    if r.returncode != 0 or not pid.isdigit():
        raise RuntimeError(f"tmux did not start the session: {r.stderr.strip()}")
    return int(pid)


def stopped(signum: int, _frame: object) -> None:
    """A probe killed from outside (its session closed) still cleans up, through the `finally` in `run`."""
    raise SystemExit(128 + signum)


def run(args: argparse.Namespace) -> str:
    started = time.time()
    names = sorted({plugin_name(d) for d in args.plugin_dir})
    locks = lock_stores(names)
    workdir = Path(tempfile.mkdtemp(prefix="probe-runner-", dir=temp_base()))
    session = workdir.name
    pid = 0
    try:
        for name in names:
            set_aside(name)
        subprocess.run(["git", "init", "-q"], cwd=workdir, check=True)
        pid = start_session(workdir, args, names)
        notes = run_steps(session, args, started + DEADLINE_S)
        pane = pane_text(capture(session, 3000))
        stop_session(session, pid)
        transcript = transcript_text(encoded_path(workdir))
    finally:
        removed = clean_apart(workdir, pid, names, locks)
    parts = [f"# probe {session} · {args.model} · {time.time() - started:.0f}s"]
    parts += [f"note: {n}" for n in notes]
    parts += ["## pane", pane, "## transcript", transcript, "## deleted", removed]
    return "\n\n".join(parts)


def main() -> None:
    if sys.argv[1:2] == ["--clean"]:
        workdir, pid, names = json.loads(sys.argv[2])
        print("\n".join(clean(Path(workdir), pid, names)))
        return
    signal.signal(signal.SIGTERM, stopped)
    signal.signal(signal.SIGHUP, stopped)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", default="sonnet")
    parser.add_argument("--plugin-dir", action="append", default=[], required=True)
    parser.add_argument("--step", action="append", default=[], required=True)
    parser.add_argument("--step-timeout", type=float, default=300)
    args = parser.parse_args()
    missing = [tool for tool in ("tmux", "git", "claude") if shutil.which(tool) is None]
    if missing:
        sys.exit(f"not on PATH: {', '.join(missing)}")
    try:
        print(run(args))
    except RuntimeError as err:
        sys.exit(str(err))


if __name__ == "__main__":
    main()
