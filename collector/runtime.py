"""服务器运行支撑：并发锁、部署钩子与常驻调度。

不依赖 GitHub Actions：定时由 `python -m collector serve` 自身完成，
数据写入后通过 AIHUB_DEPLOY_COMMAND 在服务器本地构建并发布站点。
"""

from __future__ import annotations

import json
import os
import random
import signal
import subprocess
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

from . import config
from .config import Settings
from .pipeline import now_iso
from .pipeline import run as run_pipeline
from .report import RunReport

Log = Callable[[str], None]


class LockHeld(RuntimeError):
    """另一个采集进程正在运行。"""


def _process_alive(pid: int) -> bool:
    """判断进程是否存活；Windows 下不使用 os.kill，避免误杀进程。"""
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        process_query_limited_information = 0x1000
        still_active = 259
        handle = kernel32.OpenProcess(process_query_limited_information, False, pid)
        if not handle:
            # 拒绝访问说明进程存在但属于其他用户
            return kernel32.GetLastError() == 5
        try:
            exit_code = ctypes.c_ulong(0)
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return exit_code.value == still_active
            return True
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return True
    return True


class RunLock:
    """基于 O_EXCL 文件锁，防止定时任务与手动执行并发写 JSON。"""

    def __init__(self, path: Path | None = None, stale_after: float = 2400) -> None:
        self.path = path or config.LOCK_FILE
        self.stale_after = stale_after
        self._owned = False

    def _read_holder(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def _age(self) -> float:
        try:
            return time.time() - self.path.stat().st_mtime
        except OSError:
            return 0.0

    def acquire(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(2):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                holder = self._read_holder()
                try:
                    pid = int(holder.get("pid") or 0)
                except (TypeError, ValueError):
                    pid = 0
                age = self._age()
                if pid == 0 and age < 60:
                    # 锁刚创建、持有者尚未写入 PID
                    raise LockHeld(f"采集任务正在启动（锁文件 {self.path}）")
                if _process_alive(pid) and age < self.stale_after:
                    raise LockHeld(
                        f"采集任务已在运行（pid={pid}，开始于 {holder.get('startedAt', '未知')}）"
                    )
                # 进程已退出或锁文件已超过最长运行时间：清理残留锁后重试
                try:
                    self.path.unlink()
                except OSError as exc:
                    raise LockHeld(f"无法清理残留运行锁 {self.path}: {exc}") from exc
                continue

            payload = {
                "pid": os.getpid(),
                "startedAt": now_iso(),
                "host": os.uname().nodename if hasattr(os, "uname") else os.environ.get("COMPUTERNAME", ""),
            }
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(json.dumps(payload, ensure_ascii=False) + "\n")
            self._owned = True
            return
        raise LockHeld(f"无法获取采集运行锁 {self.path}")

    def release(self) -> None:
        if not self._owned:
            return
        try:
            self.path.unlink()
        except OSError:
            pass
        self._owned = False

    def __enter__(self) -> "RunLock":
        self.acquire()
        return self

    def __exit__(self, *exc_info) -> bool:
        self.release()
        return False


def run_deploy_hook(settings: Settings, log: Log = print) -> str:
    """数据写入后执行部署命令；返回 ok / failed / not-configured。"""
    command = (settings.deploy_command or "").strip()
    if not command:
        log("[deploy] 数据已更新，但未配置 AIHUB_DEPLOY_COMMAND，跳过部署")
        return "not-configured"

    log(f"[deploy] 数据已更新，执行部署命令：{command}")
    try:
        completed = subprocess.run(
            command,
            shell=True,
            cwd=str(config.ROOT),
            timeout=settings.deploy_timeout,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
    except subprocess.TimeoutExpired:
        log(f"[deploy] 部署命令超时（{settings.deploy_timeout}s）")
        return "failed"

    output = ((completed.stdout or "") + (completed.stderr or "")).strip()
    for line in output.splitlines()[-40:]:
        log(f"[deploy] {line}")
    if completed.returncode == 0:
        log("[deploy] 部署完成")
        return "ok"
    log(f"[deploy] 部署失败，退出码 {completed.returncode}")
    return "failed"


@dataclass
class RunOutcome:
    report: RunReport | None
    skipped: bool = False
    deploy_status: str = "not-run"


def execute_run(
    settings: Settings,
    *,
    vendor_filter: str | None = None,
    dry_run: bool = False,
    report_path: str | Path | None = None,
    summary_path: str | Path | None = None,
    log: Log = print,
) -> RunOutcome:
    """获取运行锁后执行一次采集，必要时触发部署命令。"""
    lock = RunLock(stale_after=settings.run_timeout + 600)
    try:
        lock.acquire()
    except LockHeld as exc:
        log(f"[lock] {exc}，本次跳过")
        return RunOutcome(report=None, skipped=True, deploy_status="skipped")

    try:
        report = run_pipeline(settings, vendor_filter=vendor_filter, dry_run=dry_run, log=log)
        if report_path:
            Path(report_path).write_text(
                json.dumps(report.to_dict(), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
        if summary_path:
            Path(summary_path).write_text(report.to_markdown(), encoding="utf-8")

        deploy_status = "not-run"
        if not dry_run and (report.totals()["changes"] > 0 or report.leaderboard_changed):
            deploy_status = run_deploy_hook(settings, log=log)
        return RunOutcome(report=report, deploy_status=deploy_status)
    finally:
        lock.release()


def _next_wait(interval_hours: float, jitter_minutes: int) -> float:
    base = max(60.0, interval_hours * 3600)
    jitter = max(0, jitter_minutes) * 60
    return max(60.0, base + random.uniform(-jitter, jitter))


def _sleep_until_deadline(seconds: float, stop: dict) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if stop["flag"]:
            return False
        time.sleep(min(5.0, max(0.0, deadline - time.monotonic())))
    return not stop["flag"]


def serve(
    settings: Settings,
    *,
    interval_hours: float | None = None,
    jitter_minutes: int | None = None,
    run_now: bool = True,
    max_runs: int = 0,
    run_options: dict | None = None,
    log: Log = print,
) -> int:
    """常驻调度：立即执行一次，之后按间隔（含抖动）循环执行，直到收到 SIGTERM/SIGINT。"""
    interval = interval_hours if interval_hours is not None else settings.serve_interval_hours
    jitter = jitter_minutes if jitter_minutes is not None else settings.serve_jitter_minutes
    options = dict(run_options or {})

    stop = {"flag": False}
    previous_handlers: dict[int, object] = {}

    def _handle_stop(signum, _frame) -> None:
        stop["flag"] = True
        log(f"[serve] 收到信号 {signum}，完成当前任务后退出")

    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        signum = getattr(signal, name, None)
        if signum is None:
            continue
        try:
            previous_handlers[signum] = signal.signal(signum, _handle_stop)
        except (ValueError, OSError):
            continue

    runs = 0
    first = True
    log(
        f"[serve] 启动：间隔 {interval:g} 小时，抖动 ±{jitter} 分钟，"
        f"首次采集{'立即执行' if run_now else '在下一轮执行'}"
    )
    try:
        while not stop["flag"]:
            if run_now or not first:
                try:
                    outcome = execute_run(settings, log=log, **options)
                    if outcome.report is not None:
                        log(f"[serve] 第 {runs + 1} 次采集完成，run_id={outcome.report.run_id}")
                except Exception as exc:  # noqa: BLE001 - 单次失败不退出常驻进程
                    log(f"[serve] 第 {runs + 1} 次采集异常：{type(exc).__name__}: {exc}")
                runs += 1
                if max_runs and runs >= max_runs:
                    break
            first = False

            wait = _next_wait(interval, jitter)
            next_at = datetime.now(timezone.utc) + timedelta(seconds=wait)
            log(f"[serve] 下次采集：{next_at.strftime('%Y-%m-%d %H:%M UTC')}（{wait / 3600:.2f} 小时后）")
            if not _sleep_until_deadline(wait, stop):
                break
    finally:
        for signum, handler in previous_handlers.items():
            try:
                signal.signal(signum, handler)
            except (ValueError, OSError):
                continue
    log("[serve] 服务已停止")
    return 0
