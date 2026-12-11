"""路径与运行配置（全部通过环境变量或 .env 文件可调，密钥不写入仓库）。"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

COLLECTOR_DIR = Path(__file__).resolve().parent
ROOT = COLLECTOR_DIR.parent


def load_dotenv(path: Path) -> None:
    """读取简单的 KEY=VALUE 配置（不覆盖已有环境变量）。"""
    if not path.exists():
        return
    try:
        lines = path.read_text(encoding="utf-8-sig", errors="ignore").splitlines()
    except OSError:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        key, sep, value = line.partition("=")
        key = key.strip()
        if not sep or not key:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        os.environ.setdefault(key, value)


def _env_path(name: str, default: Path) -> Path:
    raw = os.environ.get(name)
    if not raw:
        return default
    try:
        return Path(raw).expanduser().resolve()
    except OSError:
        return default


load_dotenv(_env_path("AIHUB_ENV_FILE", ROOT / ".env"))

# 服务器部署时可把数据、状态、变更记录指向独立目录（例如挂载盘或 /var/lib）
DATA_DIR = _env_path("AIHUB_DATA_DIR", ROOT / "src" / "data")
STATE_DIR = _env_path("AIHUB_STATE_DIR", COLLECTOR_DIR / "state")
CHANGELOG_DIR = _env_path("AIHUB_CHANGELOG_DIR", COLLECTOR_DIR / "changelog")

VENDORS_FILE = DATA_DIR / "vendors.json"
MODELS_FILE = DATA_DIR / "models.json"
TIMELINE_FILE = DATA_DIR / "timeline.json"
RANKINGS_FILE = DATA_DIR / "rankings.json"
BENCHMARKS_FILE = DATA_DIR / "benchmarks.json"
SOURCES_FILE = DATA_DIR / "sources.json"

STATE_FILE = STATE_DIR / "source_state.json"
PENDING_FILE = STATE_DIR / "pending.json"
REPORT_FILE = STATE_DIR / "last_report.json"
LOCK_FILE = STATE_DIR / "run.lock"

DEFAULT_USER_AGENT = "AIHUB-Collector/1.0 (official-source-only)"


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


@dataclass
class Settings:
    user_agent: str = DEFAULT_USER_AGENT
    timeout: int = 30
    max_retries: int = 3
    host_delay: float = 1.5
    max_items_per_source: int = 8
    source_timeout: int = 90
    run_timeout: int = 1800
    lookback_days: int = 180
    stale_hours: int = 72
    max_response_bytes: int = 4_000_000
    respect_robots: bool = True
    ai_api_base: str = ""
    ai_api_key: str = ""
    ai_model: str = ""
    ai_timeout: int = 60
    github_token: str = ""
    dry_run: bool = False
    use_ai: bool = True
    # 服务器部署：数据有变化后执行的本地构建/发布命令，以及常驻调度间隔
    deploy_command: str = ""
    deploy_timeout: int = 900
    serve_interval_hours: float = 6.0
    serve_jitter_minutes: int = 15

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            user_agent=os.environ.get("AIHUB_USER_AGENT") or DEFAULT_USER_AGENT,
            timeout=_env_int("AIHUB_TIMEOUT", 30),
            max_retries=_env_int("AIHUB_MAX_RETRIES", 3),
            host_delay=_env_float("AIHUB_HOST_DELAY", 1.5),
            max_items_per_source=_env_int("AIHUB_MAX_ITEMS", 8),
            source_timeout=_env_int("AIHUB_SOURCE_TIMEOUT", 90),
            run_timeout=_env_int("AIHUB_RUN_TIMEOUT", 1800),
            lookback_days=_env_int("AIHUB_LOOKBACK_DAYS", 180),
            stale_hours=_env_int("AIHUB_STALE_HOURS", 72),
            max_response_bytes=_env_int("AIHUB_MAX_RESPONSE_BYTES", 4_000_000),
            respect_robots=os.environ.get("AIHUB_RESPECT_ROBOTS", "1") != "0",
            ai_api_base=os.environ.get("AI_API_BASE", "").rstrip("/"),
            ai_api_key=os.environ.get("AI_API_KEY", ""),
            ai_model=os.environ.get("AI_MODEL", ""),
            ai_timeout=_env_int("AI_TIMEOUT", 60),
            github_token=os.environ.get("GITHUB_TOKEN", ""),
            use_ai=os.environ.get("AIHUB_USE_AI", "1") != "0",
            deploy_command=os.environ.get("AIHUB_DEPLOY_COMMAND", "").strip(),
            deploy_timeout=_env_int("AIHUB_DEPLOY_TIMEOUT", 900),
            serve_interval_hours=_env_float("AIHUB_SERVE_INTERVAL_HOURS", 6.0),
            serve_jitter_minutes=_env_int("AIHUB_SERVE_JITTER_MINUTES", 15),
        )

    @property
    def ai_enabled(self) -> bool:
        return bool(self.use_ai and self.ai_api_key and self.ai_model and self.ai_api_base)
