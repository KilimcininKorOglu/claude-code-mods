"""Tests of scripts/probe.py: whole probes in a real tmux, with stub_claude.py in the place of `claude`.

Every probe has its own HOME, config directory and tmux server, and all of them run at the same time, because
each one waits for a pane. Run them with `make test`.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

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
        for name in ("mod", "a-mod"):
            manifest = self.home / name / ".claude-plugin" / "plugin.json"
            manifest.parent.mkdir(parents=True)
            manifest.write_text(json.dumps({"name": name}))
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


def wait_until(check: object, seconds: float) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if check():  # type: ignore[operator]
            return True
        time.sleep(0.2)
    return False


class ProbeTest(unittest.TestCase):
    worlds: dict[str, Probe]
    refused: subprocess.CompletedProcess[str]
    stores_around_refusal: tuple[dict[str, str], dict[str, str]]

    @classmethod
    def setUpClass(cls) -> None:
        cls.worlds = {
            "plain": Probe("merhaba", LONG, store={"mod_inline-stub.json": "mine", "other_inline-1.json": "of another session"}),
            "question": Probe("ask", "after it"),
            "exit": Probe("/exit", "after it"),
            "killed": Probe("merhaba", "merhaba", "merhaba", store={"mod_inline-stub.json": "mine"}),
            "crashed": Probe("merhaba", store={"mod_inline-stub.json": "of the killed probe", "mod_inline-stub.json.probe": "mine"}),
            "purge fails": Probe("merhaba", env={"STUB_PURGE_FAILS": "1"}),
        }
        cls.addClassCleanup(cls.end)
        cls.kill_and_refuse(cls.worlds["killed"])
        for world in cls.worlds.values():
            world.finish()

    @classmethod
    def kill_and_refuse(cls, world: Probe) -> None:
        """Starts a second probe of the same plugin while the first runs, then ends the first the way the engine does."""
        if not wait_until(lambda: any("argv" in e for e in world.log()), 40):
            raise AssertionError("the probe to kill never started its session")
        before = world.stores()
        cls.refused = subprocess.run([sys.executable, "-B", str(PROBE), "--step-timeout", "20", "--plugin-dir", str(world.home / "a-mod"), "--plugin-dir", str(world.home / "mod"), "--step=x"], env=world.env, capture_output=True, text=True, timeout=120)
        cls.stores_around_refusal = (before, world.stores())
        world.process.send_signal(signal.SIGTERM)
        time.sleep(1.5)
        world.process.kill()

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

    def test_the_stored_settings_stay_out_of_the_probe_and_come_back(self) -> None:
        world = self.worlds["plain"]
        self.assertFalse(world.log()[0]["store"], "the probe saw the settings stored before it")
        self.assertEqual(world.stores(), {"mod_inline-stub.json": "mine", "other_inline-1.json": "of another session"})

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

    def test_a_killed_probe_still_cleans_up(self) -> None:
        world = self.worlds["killed"]
        self.assertTrue(wait_until(lambda: world.left() == [] and world.stores() == {"mod_inline-stub.json": "mine"}, 40), [world.left(), world.stores()])
        self.assertFalse(Path(world.workdir()).exists())

    def test_a_second_probe_of_the_same_plugin_is_refused(self) -> None:
        self.assertEqual((self.refused.returncode, self.refused.stdout), (1, ""))
        self.assertIn("another probe of mod is running", self.refused.stderr)
        self.assertEqual(sum("argv" in e for e in self.worlds["killed"].log()), 1)
        self.assertEqual(self.stores_around_refusal[0], self.stores_around_refusal[1])

    def test_settings_a_crashed_probe_set_aside_come_back(self) -> None:
        self.assertEqual(self.worlds["crashed"].stores(), {"mod_inline-stub.json": "mine"})

    def test_a_purge_that_fails_is_reported(self) -> None:
        self.assertIn("failed (exit 1): the config file is locked", self.worlds["purge fails"].out)

    def test_a_probe_out_of_time_types_no_further_step(self) -> None:
        spec = importlib.util.spec_from_file_location("probe", PROBE)
        assert spec is not None and spec.loader is not None
        probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(probe)
        self.assertLess(probe.DEADLINE_S, 600, "the engine ends the script at 600 s")
        with mock.patch.object(probe, "wait_ready"), mock.patch.object(probe, "submit") as submit, mock.patch.object(probe, "wait_done", return_value=None):
            notes = probe.run_steps("s", argparse.Namespace(step=["first", "second"], step_timeout=60.0), time.time() - 1)
        submit.assert_not_called()
        self.assertEqual(notes, [f"stopped after {probe.DEADLINE_S:.0f}s, before the step: first"])

    def test_a_missing_program_is_named_before_anything_starts(self) -> None:
        r = subprocess.run([sys.executable, "-B", str(PROBE), "--plugin-dir", "/nowhere", "--step=x"], env={"PATH": "/nowhere", "HOME": "/nowhere"}, capture_output=True, text=True, timeout=30)
        self.assertEqual((r.returncode, r.stdout, r.stderr.strip()), (1, "", "not on PATH: tmux, git, claude"))


if __name__ == "__main__":
    unittest.main()
