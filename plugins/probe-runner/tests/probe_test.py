"""Tests of scripts/probe.py: whole probes in a real tmux, with stub_claude.py in the place of `claude`.

Every probe has its own HOME, config directory and tmux server, and all of them run at the same time, because
each one waits for a pane. Run them with `make test`.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROBE = HERE.parent / "scripts" / "probe.py"
LONG = "/note " + "elma armut kiraz " * 100


class Probe:
    """One run of the script in a world of its own."""

    def __init__(self, *steps: str, env: dict[str, str] | None = None, store: dict[str, str] | None = None) -> None:
        # A tmux socket path has a length limit of about 100 characters, so the world goes under /tmp.
        self.home = Path(tempfile.mkdtemp(prefix="pt-", dir="/tmp")).resolve()
        self.config = self.home / "config"
        self.store = self.config / "plugins" / "store"
        self.store.mkdir(parents=True)
        for name, text in (store or {}).items():
            (self.store / name).write_text(text)
        (self.config / "plans").mkdir()
        (self.config / "plans" / "mine.md").write_text("a plan of the person")
        manifest = self.home / "mod" / ".claude-plugin" / "plugin.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text('{"name": "mod"}')
        bin_dir = self.home / "bin"
        bin_dir.mkdir()
        shutil.copy(HERE / "stub_claude.py", bin_dir / "claude")
        (bin_dir / "claude").chmod(0o755)
        self.env = {**os.environ, "HOME": str(self.home), "CLAUDE_CONFIG_DIR": str(self.config), "TMUX_TMPDIR": str(self.home), "PATH": f"{bin_dir}:{os.environ['PATH']}", "CLAUDE_CODE_MESSAGING_TOKEN": "of the parent", **(env or {})}
        self.env.pop("TMUX", None)
        self.steps = steps
        self.started = time.time()
        self.process = self.start()

    def start(self) -> subprocess.Popen[str]:
        argv = [sys.executable, "-B", str(PROBE), "--step-timeout", "60", "--plugin-dir", str(self.home / "mod"), *(f"--step={s}" for s in self.steps)]
        return subprocess.Popen(argv, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

    def finish(self) -> None:
        self.out, self.err = self.process.communicate(timeout=150)
        self.took = time.time() - self.started

    def log(self) -> list[dict]:
        path = self.config / "stub.log"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def workdir(self) -> str:
        """The probe's directory, from the purge or the start its claude logged."""
        return next(entry["purge"][-1] for entry in self.log() if "purge" in entry)

    def left(self) -> list[str]:
        """What names the probe anywhere in its world."""
        return [str(p) for p in self.home.rglob("*probe-runner-*")]

    def stores(self) -> dict[str, str]:
        return {p.name: p.read_text() for p in self.store.iterdir()}


class ProbeTest(unittest.TestCase):
    worlds: dict[str, Probe]

    @classmethod
    def setUpClass(cls) -> None:
        cls.worlds = {
            "plain": Probe("merhaba", LONG, store={"mod_inline-stub.json": "mine", "other_inline-1.json": "of another session"}),
            "question": Probe("ask", "after it"),
            "exit": Probe("/exit", "after it"),
            "purge fails": Probe("merhaba", env={"STUB_PURGE_FAILS": "1"}),
        }
        cls.addClassCleanup(cls.end)
        for world in cls.worlds.values():
            world.finish()

    @classmethod
    def end(cls) -> None:
        for world in cls.worlds.values():
            if world.process.poll() is None:
                world.process.kill()
                world.process.wait()
            subprocess.run(["tmux", "kill-server"], env=world.env, capture_output=True)
            shutil.rmtree(world.home)

    def test_a_probe_leaves_nothing(self) -> None:
        world = self.worlds["plain"]
        self.assertEqual(world.process.returncode, 0, world.err)
        self.assertEqual(world.left(), [])
        self.assertFalse(Path(world.workdir()).exists())
        self.assertTrue((world.config / "plans" / "mine.md").exists())

    def test_an_answer_that_quotes_the_busy_text_does_not_hold_the_step(self) -> None:
        self.assertNotIn("note:", self.worlds["plain"].out)

    def test_the_session_does_not_get_what_names_the_calling_one(self) -> None:
        self.assertNotIn("CLAUDE_CODE_MESSAGING_TOKEN", self.worlds["plain"].log()[0]["env"])

    def test_a_long_slash_command_is_typed_and_not_pasted(self) -> None:
        self.assertIn(f"answer to {LONG[:40]} ({len(LONG.strip())})", self.worlds["plain"].out)

    def test_the_report_holds_tables_and_no_copy_of_the_request(self) -> None:
        self.assertIn("│ Elma  │", self.worlds["plain"].out)
        self.assertNotIn("account mail", self.worlds["plain"].out)

    def test_a_question_stops_the_probe_at_once(self) -> None:
        world = self.worlds["question"]
        self.assertIn("note: a question or a menu waits for an answer after the step: ask", world.out)
        self.assertIn("Do you want to proceed?", world.out)
        self.assertLess(world.took, 45)

    def test_a_step_that_ends_claude_stops_the_probe_at_once(self) -> None:
        world = self.worlds["exit"]
        self.assertIn("note: claude ended in the step: /exit", world.out)
        self.assertIn("goodbye", world.out)
        self.assertLess(world.took, 45)

    def test_a_purge_that_fails_is_reported(self) -> None:
        self.assertIn("failed (exit 1): the config file is locked", self.worlds["purge fails"].out)

    def test_a_missing_program_is_named_before_anything_starts(self) -> None:
        r = subprocess.run([sys.executable, "-B", str(PROBE), "--plugin-dir", "/nowhere", "--step=x"], env={"PATH": "/nowhere", "HOME": "/nowhere"}, capture_output=True, text=True, timeout=30)
        self.assertEqual((r.returncode, r.stdout, r.stderr.strip()), (1, "", "not on PATH: tmux, git, claude"))


if __name__ == "__main__":
    unittest.main()
