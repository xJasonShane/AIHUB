"""HTTP 抓取：UA、超时、重试、限速、robots.txt 遵守，不绕过登录/验证码/付费墙。"""

from __future__ import annotations

import gzip
import http.client
import json
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
import zlib
from dataclasses import dataclass

from .config import Settings


class FetchError(Exception):
    """抓取失败（网络、状态码、robots 禁止等）。"""

    retryable = True


@dataclass
class Response:
    url: str
    status: int
    text: str
    content_type: str


class HttpClient:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._last_by_host: dict[str, float] = {}
        self._robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}

    # ---------- robots ----------
    def _robots_for(self, url: str):
        parts = urllib.parse.urlsplit(url)
        host = parts.netloc.lower()
        if host in self._robots:
            return self._robots[host]
        parser = urllib.robotparser.RobotFileParser()
        robots_url = f"{parts.scheme}://{host}/robots.txt"
        try:
            request = urllib.request.Request(
                robots_url, headers={"User-Agent": self.settings.user_agent}
            )
            with urllib.request.urlopen(request, timeout=self.settings.timeout) as resp:
                body = resp.read(200_000).decode("utf-8", "ignore")
            parser.parse(body.splitlines())
            self._robots[host] = parser
        except Exception:  # noqa: BLE001 - 取不到 robots.txt 时按允许处理
            self._robots[host] = None
        return self._robots[host]

    def allowed(self, url: str) -> bool:
        if not self.settings.respect_robots:
            return True
        parser = self._robots_for(url)
        if parser is None:
            return True
        try:
            return parser.can_fetch(self.settings.user_agent, url)
        except Exception:  # noqa: BLE001
            return True

    # ---------- 限速 ----------
    def _throttle(self, url: str) -> None:
        host = urllib.parse.urlsplit(url).netloc.lower()
        last = self._last_by_host.get(host)
        if last is not None:
            wait = self.settings.host_delay - (time.monotonic() - last)
            if wait > 0:
                time.sleep(wait)
        self._last_by_host[host] = time.monotonic()

    # ---------- 抓取 ----------
    def get(self, url: str, accept: str = "*/*", extra_headers: dict | None = None) -> Response:
        if not self.allowed(url):
            error = FetchError(f"robots.txt 禁止抓取: {url}")
            error.retryable = False
            raise error

        last_error: FetchError | None = None
        for attempt in range(1, self.settings.max_retries + 1):
            self._throttle(url)
            try:
                return self._fetch_once(url, accept, extra_headers)
            except FetchError as exc:
                last_error = exc
                if not getattr(exc, "retryable", True) or attempt == self.settings.max_retries:
                    break
                time.sleep(min(30, 2**attempt))
        raise last_error or FetchError(f"抓取失败: {url}")

    def _fetch_once(self, url: str, accept: str, extra_headers: dict | None = None) -> Response:
        headers = {
            "User-Agent": self.settings.user_agent,
            "Accept": accept,
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        }
        if extra_headers:
            headers.update(extra_headers)
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=self.settings.timeout) as resp:
                chunks = bytearray()
                while len(chunks) < self.settings.max_response_bytes:
                    try:
                        chunk = resp.read(min(65536, self.settings.max_response_bytes - len(chunks)))
                    except http.client.IncompleteRead as exc:
                        # 分块传输在连接提前关闭时保留已读取的内容
                        if exc.partial:
                            chunks.extend(exc.partial)
                        break
                    if not chunk:
                        break
                    chunks.extend(chunk)
                raw = bytes(chunks)
                headers = {k.lower(): v for k, v in resp.headers.items()}
                status = resp.status
                final_url = resp.geturl()
        except urllib.error.HTTPError as exc:
            error = FetchError(f"HTTP {exc.code}: {url}")
            error.retryable = exc.code in (408, 425, 429, 500, 502, 503, 504)
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            if exc.code == 429 and retry_after and retry_after.isdigit():
                time.sleep(min(60, int(retry_after)))
            raise error from exc
        except Exception as exc:  # noqa: BLE001
            raise FetchError(f"{type(exc).__name__}: {exc} ({url})") from exc

        encoding = headers.get("content-encoding", "").lower()
        if encoding == "gzip":
            try:
                raw = gzip.decompress(raw)
            except OSError:
                pass
        elif encoding == "deflate":
            try:
                raw = zlib.decompress(raw)
            except zlib.error:
                pass

        text = raw.decode("utf-8", "ignore")
        return Response(
            url=final_url,
            status=status,
            text=text,
            content_type=headers.get("content-type", ""),
        )

    def get_json(self, url: str, extra_headers: dict | None = None):
        response = self.get(url, accept="application/json", extra_headers=extra_headers)
        try:
            return json.loads(response.text)
        except json.JSONDecodeError as exc:
            raise FetchError(f"JSON 解析失败: {url}") from exc
