"""服务器运行支撑测试：运行锁、部署钩子、常驻调度。"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from collector import config, runtime


class RunLockTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "run.lock"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_second_holder_is_rejected(self) -> None:
        with runtime.RunLock(path=self.path):
            self.assertTrue(self.path.exists())
            with self.assertRaises(runtime.LockHeld):
                runtime.RunLock(path=self.path).acquire()
        self.assertFalse(self.path.exists())
        # 释放后可以重新获取
        with runtime.RunLock(path=self.path):
            holder = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(holder["pid"], os.getpid())

    def test_stale_lock_from_dead_process_is_replaced(self) -> None:
        pid_file = Path(self.tmp.name) / "child.pid"
        subprocess.run(
            [
                sys.executable,
                "-c",
                f"import os, pathlib; pathlib.Path(r'{pid_file}').write_text(str(os.getpid()))",
            ],
            check=True,
        )
        self.path.write_text(
            json.dumps({"pid": int(pid_file.read_text()), "startedAt": "2026-01-01T00:00:00Z"}),
            encoding="utf-8",
        )
        with runtime.RunLock(path=self.path):
            holder = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(holder["pid"], os.getpid())
        self.assertIn("host", holder)


class DeployHookTest(unittest.TestCase):
    def _settings(self, command: str, timeout: int = 30) -> config.Settings:
        return config.Settings(use_ai=False, deploy_command=command, deploy_timeout=timeout)

    def test_not_configured(self) -> None:
        logs: list[str] = []
        status = runtime.run_deploy_hook(self._settings(""), log=logs.append)
        self.assertEqual(status, "not-configured")
        self.assertTrue(any("AIHUB_DEPLOY_COMMAND" in line for line in logs))

    def test_success_command(self) -> None:
        logs: list[str] = []
        command = f'"{sys.executable}" -c "print(\'deploy-ok\')"'
        status = runtime.run_deploy_hook(self._settings(command), log=logs.append)
        self.assertEqual(status, "ok")
        self.assertTrue(any("deploy-ok" in line for line in logs))

    def test_failed_command(self) -> None:
        command = f'"{sys.executable}" -c "import sys; sys.exit(3)"'
        status = runtime.run_deploy_hook(self._settings(command), log=lambda _: None)
        self.assertEqual(status, "failed")

    def test_timeout(self) -> None:
        command = f'"{sys.executable}" -c "import time; time.sleep(5)"'
        status = runtime.run_deploy_hook(self._settings(command, timeout=1), log=lambda _: None)
        self.assertEqual(status, "failed")


class ExecuteRunTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.lock_path = Path(self.tmp.name) / "run.lock"
        self.patch = mock.patch.object(runtime.config, "LOCK_FILE", self.lock_path)
        self.patch.start()

    def tearDown(self) -> None:
        self.patch.stop()
        self.tmp.cleanup()

    def test_skips_when_another_run_holds_the_lock(self) -> None:
        with runtime.RunLock(path=self.lock_path):
            outcome = runtime.execute_run(config.Settings(use_ai=False), log=lambda _: None)
        self.assertTrue(outcome.skipped)
        self.assertIsNone(outcome.report)

    def test_deploy_runs_when_data_changed(self) -> None:
        report = mock.Mock()
        report.totals.return_value = {"changes": 2}
        with mock.patch.object(runtime, "run_pipeline", return_value=report), mock.patch.object(
            runtime, "run_deploy_hook", return_value="ok"
        ) as deploy:
            outcome = runtime.execute_run(
                config.Settings(use_ai=False, deploy_command="echo deploy"), log=lambda _: None
            )
        self.assertEqual(outcome.deploy_status, "ok")
        deploy.assert_called_once()
        self.assertFalse(self.lock_path.exists())

    def test_deploy_skipped_for_dry_run(self) -> None:
        report = mock.Mock()
        report.totals.return_value = {"changes": 2}
        with mock.patch.object(runtime, "run_pipeline", return_value=report), mock.patch.object(
            runtime, "run_deploy_hook"
        ) as deploy:
            outcome = runtime.execute_run(
                config.Settings(use_ai=False, deploy_command="echo deploy"),
                dry_run=True,
                log=lambda _: None,
            )
        deploy.assert_not_called()
        self.assertEqual(outcome.deploy_status, "not-run")


class ServeTest(unittest.TestCase):
    def test_serve_stops_after_max_runs(self) -> None:
        with mock.patch.object(
            runtime, "execute_run", return_value=runtime.RunOutcome(report=None)
        ) as execute, mock.patch.object(runtime, "_next_wait", return_value=0):
            code = runtime.serve(
                config.Settings(use_ai=False),
                interval_hours=0.001,
                jitter_minutes=0,
                run_now=True,
                max_runs=2,
                log=lambda _: None,
            )
        self.assertEqual(code, 0)
        self.assertEqual(execute.call_count, 2)

    def test_serve_continues_after_run_error(self) -> None:
        with mock.patch.object(
            runtime,
            "execute_run",
            side_effect=[RuntimeError("boom"), runtime.RunOutcome(report=None)],
        ) as execute, mock.patch.object(runtime, "_next_wait", return_value=0):
            code = runtime.serve(
                config.Settings(use_ai=False),
                interval_hours=0.001,
                jitter_minutes=0,
                run_now=True,
                max_runs=2,
                log=lambda _: None,
            )
        self.assertEqual(code, 0)
        self.assertEqual(execute.call_count, 2)

    def test_next_wait_respects_jitter_bounds(self) -> None:
        for _ in range(50):
            wait = runtime._next_wait(2, 10)
            self.assertGreaterEqual(wait, 60)
            self.assertLessEqual(wait, 2 * 3600 + 600)


if __name__ == "__main__":
    unittest.main()
