"""采集程序单元测试：python -m unittest discover -s tests -v"""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from collector import config, dedupe, extract, filters, health, leaderboard, pipeline, sources, store, utils, validate
from collector.extract import Candidate, PageInfo
from collector.http_client import FetchError


class UtilsTest(unittest.TestCase):
    def test_normalize_url(self):
        self.assertEqual(
            utils.normalize_url("https://www.example.com/a/?utm_source=x&b=2#frag"),
            "https://example.com/a?b=2",
        )
        self.assertEqual(utils.normalize_url("https://example.com"), "https://example.com/")

    def test_parse_date(self):
        self.assertEqual(utils.parse_date("2026-12-09T10:00:00Z"), "2026-12-09")
        self.assertEqual(utils.parse_date("Tue, 09 Dec 2026 10:00:00 GMT"), "2026-12-09")
        self.assertEqual(utils.parse_date("2026年12月9日"), "2026-12-09")
        self.assertIsNone(utils.parse_date("2026-12"))

    def test_host_allowed(self):
        self.assertTrue(utils.host_allowed("https://blog.example.com/x", ["example.com"]))
        self.assertFalse(utils.host_allowed("https://evil.com/x", ["example.com"]))

    def test_slugify(self):
        self.assertEqual(utils.slugify("GPT-6.2 Astra"), "gpt-6-2-astra")
        self.assertTrue(utils.slugify("盘古").startswith("item-"))


class ExtractTest(unittest.TestCase):
    def test_parse_page(self):
        html = """
        <html><head>
          <title>Introducing FLUX 3.1 Image</title>
          <meta name="description" content="New image model" />
          <meta property="article:published_time" content="2026-12-03T09:00:00Z" />
        </head><body><p>FLUX 3.1 Image is a new image model with 16 MP support.</p>
        <script>ignored()</script></body></html>
        """
        page = extract.parse_page("https://bfl.ai/blog/flux-3-1", html)
        self.assertEqual(page.title, "Introducing FLUX 3.1 Image")
        self.assertEqual(page.published_at, "2026-12-03")
        self.assertIn("FLUX 3.1 Image", page.text)
        self.assertNotIn("ignored", page.text)

    def test_extract_name_requires_page_evidence(self):
        page = PageInfo(url="u", text="FLUX 3.1 Image 发布，支持 16 MP 输出")
        name = extract.extract_name(
            "Introducing FLUX 3.1 Image", page.text, {"flux"}, "Black Forest Labs"
        )
        self.assertEqual(name, "FLUX 3.1 Image")

    def test_extract_name_rejects_vendor_prefixed_non_model(self):
        page = PageInfo(url="u", text="OpenAI for Chile 面向智利用户提供服务")
        name = extract.extract_name("Introducing OpenAI for Chile", page.text, {"gpt"}, "OpenAI")
        self.assertIsNone(name)

    def test_extract_name_rejects_name_not_in_page(self):
        page = PageInfo(url="u", text="今天我们发布了一个新东西")
        name = extract.extract_name("Introducing FLUX 3.1 Image", page.text, {"flux"}, "BFL")
        self.assertIsNone(name)

    def test_extract_name_rejects_api_feature_titles(self):
        page = PageInfo(
            url="u",
            text="Tool retrieval in the Gemini API lets developers fetch tools dynamically.",
        )
        self.assertIsNone(
            extract.extract_name(
                "Introducing tool retrieval in the Gemini API", page.text, {"gemini"}, "Google"
            )
        )

    def test_date_from_url_and_page(self):
        self.assertEqual(extract.date_from_url("https://x.com/news/2026/12/07/post"), "2026-12-07")
        self.assertIsNone(extract.date_from_url("https://x.com/news/2026/6/post"))
        page = extract.parse_page(
            "https://x.com/news/2026/12/07/post",
            "<html><head><title>t</title></head><body><p>正文</p></body></html>",
        )
        self.assertEqual(page.published_at, "2026-12-07")

    def test_infer_category_and_type(self):
        self.assertEqual(extract.infer_category("FLUX 3.1 Video 正式发布"), "视频")
        self.assertEqual(extract.infer_category("Cohere Transcribe 2 发布"), "语音")
        self.assertEqual(extract.infer_release_type("发布 Seed2.0（Early Access）"), "预览版")
        self.assertEqual(extract.infer_release_type("开源 openPangu-2.0-Flash"), "开放权重")

    def test_parse_ai_json_handles_code_fence(self):
        data = extract.parse_ai_json('```json\n{"isModelRelease": true}\n```')
        self.assertTrue(data["isModelRelease"])
        with self.assertRaises(extract.AIExtractionError):
            extract.parse_ai_json("no json here")

    def test_apply_ai_rejects_non_release(self):
        candidate = Candidate(
            vendor="openai",
            source_id="s",
            url="https://openai.com/index/x",
            official_title="t",
            source_name="n",
            model_name="GPT-9",
            release_date="2026-12-01",
        )
        page = PageInfo(url="u", text="GPT-9")
        merged, _ = extract.apply_ai(candidate, {"isModelRelease": False}, page)
        self.assertIsNone(merged)

    def test_apply_ai_ignores_name_not_in_page(self):
        candidate = Candidate(
            vendor="openai",
            source_id="s",
            url="https://openai.com/index/x",
            official_title="t",
            source_name="n",
            model_name="GPT-9",
            release_date="2026-12-01",
        )
        page = PageInfo(url="u", text="正文里没有模型名")
        merged, warnings = extract.apply_ai(
            candidate, {"isModelRelease": True, "modelName": "Hallucinated-1"}, page
        )
        self.assertEqual(merged.model_name, "GPT-9")
        self.assertTrue(any("未出现在公告正文" in w for w in warnings))


class ValidateTest(unittest.TestCase):
    def _candidate(self, **overrides) -> Candidate:
        base = dict(
            vendor="openai",
            source_id="s",
            url="https://openai.com/index/gpt-9",
            official_title="Introducing GPT-9",
            source_name="OpenAI 官方新闻",
            model_name="GPT-9",
            release_date="2026-12-01",
            release_type="正式发布",
            category="文本",
            summary="OpenAI 于 2026-12-01 发布 GPT-9，官方公告标题为《Introducing GPT-9》。",
        )
        base.update(overrides)
        return Candidate(**base)

    def test_valid_candidate(self):
        result = validate.validate_candidate(
            self._candidate(),
            vendor_slugs={"openai"},
            allowed_hosts=["openai.com"],
            page_text="Introducing GPT-9, a new model",
        )
        self.assertTrue(result.ok, result.errors)

    def test_rejects_unknown_host_and_future_date(self):
        result = validate.validate_candidate(
            self._candidate(url="https://news.example.com/gpt-9", release_date="2099-01-01"),
            vendor_slugs={"openai"},
            allowed_hosts=["openai.com"],
            page_text="GPT-9",
        )
        self.assertFalse(result.ok)
        self.assertTrue(any("白名单" in e for e in result.errors))
        self.assertTrue(any("晚于" in e for e in result.errors))

    def test_rejects_name_not_in_page(self):
        result = validate.validate_candidate(
            self._candidate(),
            vendor_slugs={"openai"},
            allowed_hosts=["openai.com"],
            page_text="完全无关的正文",
        )
        self.assertFalse(result.ok)
        self.assertTrue(any("未出现在官方公告正文" in e for e in result.errors))


class DedupeTest(unittest.TestCase):
    def setUp(self):
        self.models = [
            {
                "slug": "gpt-6",
                "name": "GPT-6 Astra",
                "vendor": "openai",
                "releaseDate": "2026-09-03",
                "summary": "既有简介",
                "highlights": ["既有要点"],
                "officialUrl": "https://openai.com/index/gpt-6",
                "sourceName": "OpenAI 官方新闻",
            }
        ]
        self.timeline = [
            {
                "id": "openai-gpt-6",
                "name": "发布 GPT-6 Astra",
                "vendor": "openai",
                "date": "2026-09-03",
                "summary": "既有记录",
                "sourceName": "OpenAI 官方新闻",
                "sourceUrl": "https://openai.com/index/gpt-6",
                "modelSlug": "gpt-6",
            }
        ]
        self.deduper = dedupe.Deduplicator(self.models, self.timeline)

    def _candidate(self, **overrides) -> Candidate:
        base = dict(
            vendor="openai",
            source_id="s",
            url="https://openai.com/index/gpt-6-2",
            official_title="发布 GPT-6.2 Astra",
            source_name="OpenAI 官方新闻",
            model_name="GPT-6.2 Astra",
            release_date="2026-11-17",
            summary="OpenAI 于 2026-11-17 发布 GPT-6.2 Astra。",
            highlights=["新要点"],
            category="文本",
        )
        base.update(overrides)
        return Candidate(**base)

    def test_new_model_and_event(self):
        candidate = self._candidate()
        model_change = self.deduper.plan_model(candidate)
        event_change = self.deduper.plan_event(candidate, "gpt-6-2-astra")
        self.assertIsNotNone(model_change)
        self.assertEqual(model_change.action, "added")
        self.assertEqual(model_change.key, "gpt-6-2-astra")
        self.assertIsNotNone(event_change)
        self.assertEqual(len(self.models), 2)
        self.assertEqual(len(self.timeline), 2)

    def test_duplicate_announcement_url(self):
        candidate = self._candidate(
            url="https://openai.com/index/gpt-6?utm_source=x", model_name="GPT-6 Astra"
        )
        self.assertIsNone(self.deduper.plan_event(candidate, "gpt-6"))
        self.assertTrue(self.deduper.has_event_for_url("openai", "https://openai.com/index/gpt-6"))

    def test_existing_model_only_fills_empty_fields(self):
        candidate = self._candidate(
            url="https://openai.com/index/gpt-6-astra-update",
            model_name="GPT-6 Astra",
            release_date="2026-09-03",
            summary="新的简介",
            highlights=["新要点"],
            category="文本",
        )
        change = self.deduper.plan_model(candidate)
        self.assertIsNotNone(change)
        self.assertEqual(change.action, "updated")
        # 既有简介不被覆盖，只补全缺失的 category
        self.assertEqual(self.models[0]["summary"], "既有简介")
        self.assertEqual(self.models[0]["category"], "文本")
        self.assertTrue(any("保留既有值" in note for note in self.deduper.snapshot_notes()))

    def test_new_version_is_linked_by_series(self):
        candidate = self._candidate(model_name="GPT-6.2 Astra", url="https://openai.com/index/gpt-6-2")
        change = self.deduper.plan_model(candidate)
        self.assertEqual(change.action, "added")
        self.assertEqual(self.models[-1]["series"], "GPT")
        self.assertTrue(any("新版本" in note for note in self.deduper.snapshot_notes()))


class _FakeResponse:
    def __init__(self, url: str, text: str):
        self.url = url
        self.text = text
        self.status = 200
        self.content_type = "text/html"


class _FakeClient:
    """按 URL 返回固定内容的假客户端，用于验证流程与隔离性。"""

    def __init__(self, pages: dict[str, str], failing: set[str] | None = None):
        self.pages = pages
        self.failing = failing or set()
        self.requested: list[str] = []

    def get(self, url: str, accept: str = "*/*", extra_headers=None):
        self.requested.append(url)
        if url in self.failing:
            raise FetchError(f"模拟失败: {url}")
        if url not in self.pages:
            raise FetchError(f"404: {url}")
        return _FakeResponse(url, self.pages[url])

    def get_json(self, url: str, extra_headers=None):
        return json.loads(self.get(url).text)


class PipelineTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.data = self.tmp / "data"
        self.data.mkdir()
        (self.data / "vendors.json").write_text(
            json.dumps(
                [
                    {
                        "slug": "openai",
                        "name": "OpenAI",
                        "region": "美国",
                        "founded": "2015",
                        "website": "https://openai.com",
                        "modelsPage": "https://openai.com",
                        "summary": "s",
                        "highlights": [],
                        "sourceName": "n",
                        "sourceUrl": "https://openai.com",
                    },
                    {
                        "slug": "bfl",
                        "name": "Black Forest Labs",
                        "region": "德国",
                        "founded": "2024",
                        "website": "https://bfl.ai",
                        "modelsPage": "https://bfl.ai/models",
                        "summary": "s",
                        "highlights": [],
                        "sourceName": "n",
                        "sourceUrl": "https://bfl.ai",
                    },
                ],
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        (self.data / "models.json").write_text("[]\n", encoding="utf-8")
        (self.data / "timeline.json").write_text("[]\n", encoding="utf-8")

        self.sources_file = self.tmp / "sources.json"
        self.sources_file.write_text(
            json.dumps(
                {
                    "sources": [
                        {
                            "id": "openai-news",
                            "vendor": "openai",
                            "name": "OpenAI 官方新闻",
                            "url": "https://openai.com/news/rss.xml",
                            "type": "rss",
                            "allowedHosts": ["openai.com"],
                        },
                        {
                            "id": "bfl-blog",
                            "vendor": "bfl",
                            "name": "BFL 官方博客",
                            "url": "https://bfl.ai/blog",
                            "type": "news",
                            "allowedHosts": ["bfl.ai"],
                        },
                    ]
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        self.patches = [
            mock.patch.object(store, "VENDORS_FILE", self.data / "vendors.json"),
            mock.patch.object(store, "MODELS_FILE", self.data / "models.json"),
            mock.patch.object(store, "TIMELINE_FILE", self.data / "timeline.json"),
            mock.patch.object(store, "CHANGELOG_DIR", self.tmp / "changelog"),
            mock.patch.object(pipeline, "SOURCES_FILE", self.sources_file),
            mock.patch.object(pipeline, "STATE_FILE", self.tmp / "state.json"),
            mock.patch.object(pipeline, "PENDING_FILE", self.tmp / "pending.json"),
            mock.patch.object(pipeline, "REPORT_FILE", self.tmp / "report.json"),
            mock.patch.object(pipeline, "RANKINGS_FILE", self.tmp / "rankings.json"),
            mock.patch.object(pipeline, "BENCHMARKS_FILE", self.tmp / "benchmarks.json"),
        ]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in self.patches:
            patch.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _settings(self, **overrides) -> config.Settings:
        settings = config.Settings(use_ai=False, host_delay=0, max_retries=1, timeout=5)
        for key, value in overrides.items():
            setattr(settings, key, value)
        return settings

    def test_source_isolation_and_write(self):
        feed = """<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>Introducing GPT-9 model</title>
          <link>https://openai.com/index/gpt-9</link>
          <pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate>
          <description>GPT-9 is a new model</description></item>
        </channel></rss>"""
        article = """
        <html><head><title>Introducing GPT-9 model</title></head>
        <body><p>OpenAI 发布 GPT-9 模型，支持 1M 上下文与推理能力。</p></body></html>
        """
        pages = {
            "https://openai.com/news/rss.xml": feed,
            "https://openai.com/index/gpt-9": article,
            "https://bfl.ai/blog": "<html><body><a href='/blog/flux-9'>x</a></body></html>",
            "https://bfl.ai/blog/flux-9": "<html><body>FLUX 9 model</body></html>",
        }
        client = _FakeClient(pages, failing={"https://bfl.ai/blog"})
        with mock.patch.object(pipeline, "HttpClient", return_value=client):
            report = pipeline.run(self._settings(), log=lambda *_: None)

        statuses = {item.source_id: item.status for item in report.sources}
        self.assertEqual(statuses["openai-news"], "ok")
        self.assertEqual(statuses["bfl-blog"], "error")  # 单个来源失败不影响其他厂商

        models = json.loads((self.data / "models.json").read_text(encoding="utf-8"))
        timeline = json.loads((self.data / "timeline.json").read_text(encoding="utf-8"))
        self.assertEqual(len(models), 1)
        self.assertEqual(models[0]["name"], "GPT-9")
        self.assertEqual(len(timeline), 1)
        self.assertEqual(timeline[0]["name"], "OpenAI 发布 GPT-9")
        self.assertEqual(timeline[0]["originalTitle"], "Introducing GPT-9 model")
        self.assertTrue((self.tmp / "changelog" / f"{report.run_id}.json").exists())

        # 回滚后数据恢复为空
        store.DataStore().rollback(report.run_id)
        self.assertEqual(json.loads((self.data / "models.json").read_text(encoding="utf-8")), [])
        self.assertEqual(json.loads((self.data / "timeline.json").read_text(encoding="utf-8")), [])

    def test_ai_failure_goes_to_pending_and_retries(self):
        feed = """<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>Introducing GPT-9 model</title>
          <link>https://openai.com/index/gpt-9</link>
          <pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate></item>
        </channel></rss>"""
        article = "<html><body><p>OpenAI 发布 GPT-9 模型。</p></body></html>"
        pages = {
            "https://openai.com/news/rss.xml": feed,
            "https://openai.com/index/gpt-9": article,
            "https://bfl.ai/blog": "<html><body>no links</body></html>",
        }
        client = _FakeClient(pages)
        settings = self._settings(use_ai=True, ai_api_base="https://ai.invalid/v1", ai_api_key="k", ai_model="m")

        with mock.patch.object(pipeline, "HttpClient", return_value=client), mock.patch.object(
            pipeline, "ai_extract", side_effect=extract.AIExtractionError("模拟 AI 失败")
        ):
            report = pipeline.run(settings, log=lambda *_: None)

        self.assertEqual(json.loads((self.data / "models.json").read_text(encoding="utf-8")), [])
        pending = json.loads((self.tmp / "pending.json").read_text(encoding="utf-8"))
        self.assertEqual(len(pending), 1)
        self.assertEqual(report.totals()["pending"], 1)

        # 第二次运行：AI 恢复正常，待重试记录被处理
        ai_result = {
            "isModelRelease": True,
            "modelName": "GPT-9",
            "series": "GPT",
            "releaseDate": "2026-12-01",
            "releaseType": "正式发布",
            "category": "文本",
            "summary": "OpenAI 发布 GPT-9 模型，面向通用任务。",
            "highlights": ["支持 1M 上下文"],
            "specs": {},
        }
        with mock.patch.object(pipeline, "HttpClient", return_value=client), mock.patch.object(
            pipeline, "ai_extract", return_value=ai_result
        ):
            pipeline.run(settings, log=lambda *_: None)

        models = json.loads((self.data / "models.json").read_text(encoding="utf-8"))
        self.assertEqual(len(models), 1)
        self.assertEqual(models[0]["series"], "GPT")
        self.assertEqual(json.loads((self.tmp / "pending.json").read_text(encoding="utf-8")), [])

    def test_no_changes_means_no_write(self):
        feed = """<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>Introducing GPT-9 model</title>
          <link>https://openai.com/index/gpt-9</link>
          <pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate></item>
        </channel></rss>"""
        article = "<html><body><p>OpenAI 发布 GPT-9 模型。</p></body></html>"
        pages = {
            "https://openai.com/news/rss.xml": feed,
            "https://openai.com/index/gpt-9": article,
            "https://bfl.ai/blog": "<html><body>no links</body></html>",
        }
        client = _FakeClient(pages)
        settings = self._settings()

        with mock.patch.object(pipeline, "HttpClient", return_value=client):
            first = pipeline.run(settings, log=lambda *_: None)
        self.assertEqual(len(first.changes), 2)

        # 第二次运行：同一公告 URL 已被收录，直接去重跳过，不再写文件
        before = (self.data / "models.json").read_text(encoding="utf-8")
        with mock.patch.object(pipeline, "HttpClient", return_value=client):
            second = pipeline.run(settings, log=lambda *_: None)
        self.assertEqual(second.changes, [])
        self.assertEqual(second.totals()["duplicates"], 1)
        self.assertEqual((self.data / "models.json").read_text(encoding="utf-8"), before)


class FiltersTest(unittest.TestCase):
    def test_model_name_from_title(self):
        self.assertEqual(
            filters.model_name_from_title(
                "DeepSeek-V4.1-Flash-1214: More Autonomy, Less Effort | DeepSeek API Docs"
            ),
            "DeepSeek-V4.1-Flash-1214",
        )
        self.assertEqual(filters.model_name_from_title("GPT-6.3 Astra: faster and cheaper"), "GPT-6.3 Astra")
        self.assertIsNone(filters.model_name_from_title("Praxis-1 Is Now Available | Runway"))
        self.assertIsNone(filters.model_name_from_title("Change Log | DeepSeek API Docs"))

    def test_non_model_names(self):
        for name in (
            "eagle3_qwen3_8b_ttt7",
            "dflash_qwen3_14b_block7",
            "GLM-5.3-BF16",
            "North-Mini-Code-1.0-w4a16",
            "stable-diffusion-3.5-medium_m1.0_npu",
            "Timestral-123M",
            "EdgeBench",
            "Gemini agent",
            "ChatGPT Wallet",
            "Ignite 2026",
        ):
            self.assertTrue(filters.is_non_model_name(name), name)
        for name in ("DeepSeek-V4.1-Flash-1214", "GPT-6.3 Astra", "NVIDIA Nemotron 3.5 Super VL"):
            self.assertFalse(filters.is_non_model_name(name), name)


class SourcesTest(unittest.TestCase):
    def test_parse_feed_and_links(self):
        feed = """<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
          <entry><title>Announcing Model X</title>
          <link rel="alternate" href="https://example.com/blog/x"/>
          <published>2026-12-01T10:00:00Z</published>
          <summary>Model X is here</summary></entry>
        </feed>"""
        items = sources.parse_feed(feed)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["url"], "https://example.com/blog/x")
        self.assertEqual(utils.parse_date(items[0]["date"]), "2026-12-01")

        links = sources.extract_links(
            "<a href='/blog/a'>a</a><a href='https://x.com/b'>b</a>", "https://example.com/blog"
        )
        self.assertIn("https://example.com/blog/a", links)

    def test_is_release_candidate(self):
        hints = {"flux", "gpt"}
        self.assertTrue(sources.is_release_candidate("发布 FLUX 3.1 Image", None, hints))
        self.assertFalse(sources.is_release_candidate("Introducing OpenAI for Chile", None, hints))
        self.assertFalse(sources.is_release_candidate("GPT-9 定价调整", None, hints))
        self.assertFalse(sources.is_release_candidate("招聘大模型工程师", None, hints))
        self.assertFalse(
            sources.is_release_candidate("Introducing tool retrieval in the Gemini API", None, hints)
        )

    def test_has_model_indicator(self):
        self.assertTrue(sources.has_model_indicator("该模型支持 1M 上下文"))
        self.assertFalse(sources.has_model_indicator("我们在智利推出了服务"))


class SourceConfigTest(unittest.TestCase):
    def _load(self, source: dict):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sources.json"
            path.write_text(json.dumps({"sources": [source]}, ensure_ascii=False), encoding="utf-8")
            return sources.load_sources(path)[0]

    def test_unknown_key_is_reported(self):
        src = self._load(
            {
                "id": "s",
                "vendor": "openai",
                "url": "https://openai.com/news/rss.xml",
                "type": "rss",
                "allowUrlPrefix": ["https://openai.com/"],
            }
        )
        self.assertTrue(any("不支持的配置项: allowUrlPrefix" in error for error in src.config_errors))

    def test_type_specific_keys_rejected(self):
        src = self._load(
            {
                "id": "s",
                "vendor": "openai",
                "url": "https://github.com/openai",
                "type": "github",
                "allowCategories": ["Research"],
            }
        )
        self.assertTrue(any("allowCategories" in error for error in src.config_errors))

    def test_invalid_filter_values_reported(self):
        src = self._load(
            {
                "id": "s",
                "vendor": "openai",
                "url": "https://openai.com/news/rss.xml",
                "type": "rss",
                "publishedAfter": "2026-10-01",
                "backfill": {"limit": 0},
                "ingestNoiseFilter": {"dropMarkers": "how to", "unknown": []},
            }
        )
        text = " ".join(src.config_errors)
        self.assertIn("publishedAfter", text)
        self.assertIn("backfill.limit", text)
        self.assertIn("dropMarkers", text)
        self.assertIn("unknown", text)

    def test_valid_config_parsed(self):
        src = self._load(
            {
                "id": "s",
                "vendor": "openai",
                "url": "https://openai.com/news/rss.xml",
                "type": "rss",
                "tier": "T1",
                "allowUrlPrefixes": ["https://openai.com/news/"],
                "denyUrlPrefixes": ["https://openai.com/news/careers"],
                "allowCategories": ["Research"],
                "denyCategories": ["Marketing"],
                "publishedAfter": "2026-10-01T00:00:00Z",
                "backfill": {"limit": 8, "months": 6},
                "ingestNoiseFilter": {"dropMarkers": ["how to"], "keepIfMatches": ["gpt"]},
            }
        )
        self.assertEqual(src.config_errors, [])
        self.assertEqual(src.allow_url_prefixes, ["https://openai.com/news/"])
        self.assertEqual(src.allow_categories, ["Research"])
        self.assertEqual(src.backfill_limit, 8)
        self.assertEqual(src.backfill_months, 6)
        self.assertEqual(src.published_after, "2026-10-01T00:00:00Z")
        self.assertEqual(src.noise_filter["keepIfMatches"], ["gpt"])


class AdmissionTest(unittest.TestCase):
    def _source(self, **overrides) -> sources.Source:
        base = dict(
            id="s",
            vendor="openai",
            name="s",
            url="https://example.com/feed.xml",
            type="rss",
            allowed_hosts=["example.com"],
            path_patterns=sources.DEFAULT_PATH_PATTERNS,
            interval_hours=6,
            enabled=True,
        )
        base.update(overrides)
        return sources.Source(**base)

    def test_parse_feed_categories(self):
        feed = """<?xml version="1.0"?><rss version="2.0"><channel><item>
          <title>发布 GPT-6</title>
          <link>https://example.com/blog/gpt-6</link>
          <pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate>
          <category>Research</category><category>Models</category>
          <description>GPT-6 is a new model</description>
        </item></channel></rss>"""
        items = sources.parse_feed(feed)
        self.assertEqual(items[0]["categories"], ["Research", "Models"])

        atom = """<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
          <entry><title>Announcing Model X</title>
          <link rel="alternate" href="https://example.com/blog/x"/>
          <published>2026-12-01T10:00:00Z</published>
          <category term="Release"/><summary>Model X is here</summary></entry>
        </feed>"""
        self.assertEqual(sources.parse_feed(atom)[0]["categories"], ["Release"])

    def test_noise_filter_and_keep_if_matches(self):
        src = self._source(
            noise_filter={
                "dropMarkersTitleOnly": ["legacy"],
                "dropMarkers": ["how to"],
                "keepIfMatches": ["gpt-9"],
            }
        )
        self.assertEqual(sources.noise_filter_reason(src, "发布 GPT-9 legacy"), None)
        self.assertEqual(sources.noise_filter_reason(src, "发布 GPT-9 legacy 说明"), None)
        self.assertEqual(sources.noise_filter_reason(src, "发布 GPT-8 legacy"), "noise")
        self.assertEqual(sources.noise_filter_reason(src, "发布 GPT-8", "A how to guide"), "noise")

    def test_category_filter(self):
        src = self._source(allow_categories=["Research"], deny_categories=["Careers"])
        self.assertIsNone(sources.noise_filter_reason(src, "发布 GPT-9", "", ["Research"]))
        self.assertEqual(sources.noise_filter_reason(src, "发布 GPT-9", "", ["Marketing"]), "category")
        self.assertEqual(
            sources.noise_filter_reason(src, "发布 GPT-9", "", ["Research", "Careers"]), "category"
        )

    def test_prefix_filter(self):
        self.assertTrue(
            sources.matches_prefixes(
                "https://example.com/blog/x",
                ["https://example.com/blog/"],
                ["https://example.com/blog/careers"],
            )
        )
        self.assertFalse(
            sources.matches_prefixes("https://example.com/careers/1", ["https://example.com/blog/"], [])
        )
        self.assertFalse(
            sources.matches_prefixes(
                "https://example.com/blog/careers", ["https://example.com/blog/"], ["https://example.com/blog/careers"]
            )
        )

    def test_discover_admission_filters(self):
        feed = """<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>发布 GPT-6.3</title><link>https://example.com/blog/gpt-6-3</link>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate><category>Research</category>
            <description>GPT-6.3 is a new model</description></item>
          <item><title>发布 GPT-6.4</title><link>https://example.com/blog/gpt-6-3?utm_source=x</link>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate><category>Research</category>
            <description>GPT-6.4 is a new model</description></item>
          <item><title>发布 GPT-6.5 legacy</title><link>https://example.com/blog/gpt-6-5</link>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate><category>Research</category></item>
          <item><title>发布 GPT-6.6</title><link>https://example.com/blog/gpt-6-6</link>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate><category>Marketing</category></item>
          <item><title>发布 GPT-6.7</title><link>https://example.com/careers/gpt-6-7</link>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate><category>Research</category></item>
          <item><title>发布 GPT-6.8</title><link>https://example.com/blog/gpt-6-8</link>
            <pubDate>Fri, 04 Dec 2026 10:00:00 GMT</pubDate><category>Research</category></item>
        </channel></rss>"""
        client = _FakeClient({"https://example.com/feed.xml": feed})
        src = self._source(
            allow_url_prefixes=["https://example.com/blog/"],
            allow_categories=["Research"],
            noise_filter={"dropMarkersTitleOnly": ["legacy"]},
            published_after="2026-12-05T00:00:00Z",
        )
        outcome = sources.discover(client, src, config.Settings(), {"gpt", "flux"})
        self.assertEqual(outcome.raw, 6)
        self.assertEqual([item.title for item in outcome.items], ["发布 GPT-6.3"])
        self.assertEqual(outcome.filtered.get("noise"), 1)
        self.assertEqual(outcome.filtered.get("category"), 1)
        self.assertEqual(outcome.filtered.get("prefix"), 1)
        self.assertEqual(outcome.filtered.get("published_after"), 1)
        self.assertEqual(outcome.filtered.get("duplicate_url"), 1)

    def test_first_import_backfill_limit(self):
        items = "".join(
            f"""<item><title>发布 GPT-{index}.0</title>
            <link>https://example.com/blog/gpt-{index}</link>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate></item>"""
            for index in range(1, 6)
        )
        feed = f"""<?xml version="1.0"?><rss version="2.0"><channel>{items}</channel></rss>"""
        client = _FakeClient({"https://example.com/feed.xml": feed})
        src = self._source(backfill_limit=2)
        outcome = sources.discover(client, src, config.Settings(), {"gpt"}, first_import=True)
        self.assertEqual(len(outcome.items), 2)
        # 非首次导入不受 backfill 上限限制
        outcome2 = sources.discover(client, src, config.Settings(), {"gpt"}, first_import=False)
        self.assertEqual(len(outcome2.items), 5)


class PipelineGovernanceTest(PipelineTest):
    """P0 治理：配置错误、旧文边界、页面级噪声与按阶段统计。"""

    def _write_sources(self, sources_list: list[dict]) -> None:
        self.sources_file.write_text(
            json.dumps({"sources": sources_list}, ensure_ascii=False), encoding="utf-8"
        )

    def test_invalid_source_config_marked_error(self):
        self._write_sources(
            [
                {
                    "id": "openai-news",
                    "vendor": "openai",
                    "name": "OpenAI 官方新闻",
                    "url": "https://openai.com/news/rss.xml",
                    "type": "rss",
                    "allowedHosts": ["openai.com"],
                    "allowUrlPrefix": ["https://openai.com/"],
                }
            ]
        )
        with mock.patch.object(pipeline, "HttpClient", return_value=_FakeClient({})):
            report = pipeline.run(self._settings(), log=lambda *_: None)
        result = report.sources[0]
        self.assertEqual(result.status, "error")
        self.assertTrue(any("不支持的配置项" in error for error in result.errors))

    def test_later_run_blocks_items_published_before_first_import_floor(self):
        from datetime import datetime, timedelta, timezone

        today = datetime.now(timezone.utc).date()
        recent_date = (today - timedelta(days=1)).isoformat()
        old_date = (today - timedelta(days=10)).isoformat()
        recent = f"{recent_date}T10:00:00Z"
        old = f"{old_date}T10:00:00Z"

        self._write_sources(
            [
                {
                    "id": "openai-news",
                    "vendor": "openai",
                    "name": "OpenAI 官方新闻",
                    "url": "https://openai.com/news/rss.xml",
                    "type": "rss",
                    "allowedHosts": ["openai.com"],
                }
            ]
        )
        article = """
        <html><head><title>Introducing GPT-9 model</title></head>
        <body><p>OpenAI 发布 GPT-9 模型，支持 1M 上下文与推理能力。</p></body></html>
        """
        feed1 = f"""<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>Introducing GPT-9 model</title><link>https://openai.com/index/gpt-9</link>
          <pubDate>{recent}</pubDate><description>GPT-9 is a new model</description></item>
        </channel></rss>"""
        pages = {
            "https://openai.com/news/rss.xml": feed1,
            "https://openai.com/index/gpt-9": article,
        }
        with mock.patch.object(pipeline, "HttpClient", return_value=_FakeClient(pages)):
            first = pipeline.run(self._settings(), log=lambda *_: None)
        self.assertEqual(len(first.changes), 2)
        self.assertEqual(first.sources[0].admitted, 1)

        # 首次导入时的近期条目不会被计入历史归档之外；后续运行会拦截早于首次导入前 48 小时的条目
        feed2 = f"""<?xml version="1.0"?><rss version="2.0"><channel>
          <item><title>Introducing GPT-9 model</title><link>https://openai.com/index/gpt-9</link>
          <pubDate>{recent}</pubDate><description>GPT-9 is a new model</description></item>
          <item><title>Introducing GPT-8 model</title><link>https://openai.com/index/gpt-8</link>
          <pubDate>{old}</pubDate><description>GPT-8 is a new model</description></item>
        </channel></rss>"""
        pages2 = {
            "https://openai.com/news/rss.xml": feed2,
            "https://openai.com/index/gpt-9": article,
            "https://openai.com/index/gpt-8": "<html><body>GPT-8 model</body></html>",
        }
        with mock.patch.object(pipeline, "HttpClient", return_value=_FakeClient(pages2)):
            second = pipeline.run(self._settings(), log=lambda *_: None)
        result = second.sources[0]
        self.assertEqual(result.duplicates, 1)
        self.assertGreaterEqual(result.filtered.get("before_first_import", 0), 1)
        models = json.loads((self.data / "models.json").read_text(encoding="utf-8"))
        self.assertEqual([model["name"] for model in models], ["GPT-9"])
        self.assertEqual(models[0]["releaseDate"], recent_date)
        self.assertNotIn(old_date, [model["releaseDate"] for model in models])

    def test_post_fetch_noise_filter_applied_to_html_pages(self):
        self._write_sources(
            [
                {
                    "id": "bfl-blog",
                    "vendor": "bfl",
                    "name": "BFL 官方博客",
                    "url": "https://bfl.ai/blog",
                    "type": "news",
                    "allowedHosts": ["bfl.ai"],
                    "ingestNoiseFilter": {"dropMarkersTitleOnly": ["legacy"]},
                }
            ]
        )
        pages = {
            "https://bfl.ai/blog": "<html><body><a href='/blog/flux-9'>x</a></body></html>",
            "https://bfl.ai/blog/flux-9": (
                "<html><head><title>Introducing FLUX 9 legacy</title></head>"
                "<body><p>FLUX 9 is a new image model.</p></body></html>"
            ),
        }
        with mock.patch.object(pipeline, "HttpClient", return_value=_FakeClient(pages)):
            report = pipeline.run(self._settings(), log=lambda *_: None)
        result = report.sources[0]
        self.assertEqual(result.status, "ok")
        self.assertGreaterEqual(result.filtered.get("noise", 0), 1)
        self.assertEqual(json.loads((self.data / "models.json").read_text(encoding="utf-8")), [])


class GitHubDiscoveryTest(unittest.TestCase):
    def test_parse_page_extracts_github_created_at_and_itemprop_date(self):
        page = extract.parse_page(
            "https://github.com/MoonshotAI/Kimi-K2.5",
            '<html><head><title>t</title><script>{"createdAt":"2026-01-30T14:29:16.000Z"}</script></head><body>x</body></html>',
        )
        self.assertEqual(page.published_at, "2026-01-30")

        page2 = extract.parse_page(
            "https://thinkingmachines.ai/news/inkling-2-small/",
            '<html><head><title>t</title><meta itemprop="datePublished" content="2026-11-05T00:00:00+00:00"></head><body>x</body></html>',
        )
        self.assertEqual(page2.published_at, "2026-11-05")

    def test_path_patterns_allow_query_style_blog_links(self):
        self.assertTrue(sources._path_matches("https://qwen.ai/blog?id=qwen4-max", ["/blog/"]))
        self.assertTrue(sources._path_matches("https://example.com/blog/post", ["/blog/"]))
        self.assertFalse(sources._path_matches("https://example.com/blogger/post", ["/blog/"]))

    def test_model_repo_classification(self):
        for name, desc in (
            ("Kimi-K2.5", "Open Visual Agentic Intelligence"),
            ("Kimi-Audio", "Kimi-Audio, an open-source audio foundation model"),
            ("Kimi-Linear", None),
            ("GLM-OCR", "GLM-OCR: Accurate x Fast x Comprehensive"),
            ("Hunyuan-7B", "Tencent Hunyuan 7B"),
            ("Seed-Coder", "Seed-Coder is a family of lightweight open-source code LLMs"),
            ("gpt-oss", "gpt-oss-120b and gpt-oss-20b are two open-weight language models"),
        ):
            self.assertTrue(filters.is_model_repo(name, desc), name)
        for name, desc in (
            ("kimi-code", "Kimi Code CLI"),
            ("qwen-code-action", "A GitHub Action that integrates Qwen Code"),
            ("Kimi-Researcher", None),
            ("Kimi-Vendor-Verifier", "Kimi-Vendor-Verifier"),
            ("HY-SOAR", "Self-Correction for Optimal Alignment and Refinement in Diffusion Models"),
            ("TCSExam", "A benchmark for theoretical computer science research"),
            ("MiniMax-Code-MiniApps", "We believe the Agent is evolving"),
            ("SDP4Bit", "official implementation of paper SDP4Bit: Toward 4-bit Communication Quantization in Sharded Data Parallelism for LLM Training"),
        ):
            self.assertFalse(filters.is_model_repo(name, desc), name)

    def test_github_org_html_parser(self):
        html = (
            '{"type":"Public","name":"Kimi-K2.5","owner":"MoonshotAI","isFork":false,'
            '"description":"Open Visual Agentic Intelligence","allTopics":[]}'
            '{"type":"Public","name":"Kimi-Audio","owner":"MoonshotAI","isFork":true,'
            '"description":"forked","allTopics":[]}'
        )
        repos = sources._github_org_repos_from_html(html, "MoonshotAI")
        self.assertEqual(repos, [{"name": "Kimi-K2.5", "description": "Open Visual Agentic Intelligence"}])

    def test_github_repo_api_metadata_skips_page_fetch(self):
        repo_list = [
            {
                "name": "Kimi-K2.5",
                "full_name": "MoonshotAI/Kimi-K2.5",
                "html_url": "https://github.com/MoonshotAI/Kimi-K2.5",
                "description": "Open Visual Agentic Intelligence",
                "created_at": "2026-01-30T14:29:16Z",
            }
        ]
        sources_file = None
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data = tmp_path / "data"
            data.mkdir()
            (data / "vendors.json").write_text(
                json.dumps(
                    [
                        {
                            "slug": "moonshot",
                            "name": "Moonshot AI",
                            "region": "中国",
                            "founded": "2023",
                            "website": "https://www.moonshot.cn",
                            "modelsPage": "https://platform.moonshot.cn/docs",
                            "summary": "s",
                            "highlights": [],
                            "sourceName": "n",
                            "sourceUrl": "https://platform.moonshot.cn/docs",
                        }
                    ],
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (data / "models.json").write_text("[]\n", encoding="utf-8")
            (data / "timeline.json").write_text("[]\n", encoding="utf-8")
            sources_file = tmp_path / "sources.json"
            sources_file.write_text(
                json.dumps(
                    {
                        "sources": [
                            {
                                "id": "moonshot-github",
                                "vendor": "moonshot",
                                "name": "Moonshot AI 官方 GitHub",
                                "url": "https://github.com/MoonshotAI",
                                "type": "github",
                                "org": "MoonshotAI",
                                "allowedHosts": ["github.com", "api.github.com"],
                                "backfill": {"limit": 40, "months": 36},
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            patches = [
                mock.patch.object(store, "VENDORS_FILE", data / "vendors.json"),
                mock.patch.object(store, "MODELS_FILE", data / "models.json"),
                mock.patch.object(store, "TIMELINE_FILE", data / "timeline.json"),
                mock.patch.object(store, "CHANGELOG_DIR", tmp_path / "changelog"),
                mock.patch.object(pipeline, "SOURCES_FILE", sources_file),
                mock.patch.object(pipeline, "STATE_FILE", tmp_path / "state.json"),
                mock.patch.object(pipeline, "PENDING_FILE", tmp_path / "pending.json"),
                mock.patch.object(pipeline, "REPORT_FILE", tmp_path / "report.json"),
                mock.patch.object(pipeline, "RANKINGS_FILE", tmp_path / "rankings.json"),
                mock.patch.object(pipeline, "BENCHMARKS_FILE", tmp_path / "benchmarks.json"),
            ]
            for patch in patches:
                patch.start()
            try:
                client = _FakeClient(
                    {"https://api.github.com/orgs/MoonshotAI/repos?sort=created&direction=desc&per_page=100": json.dumps(repo_list)}
                )
                settings = config.Settings(use_ai=False, host_delay=0, max_retries=1, timeout=5)
                with mock.patch.object(pipeline, "HttpClient", return_value=client):
                    report = pipeline.run(settings, log=lambda *_: None)
                self.assertEqual(report.sources[0].candidates, 1)
                models = json.loads((data / "models.json").read_text(encoding="utf-8"))
                self.assertEqual(models[0]["name"], "Kimi-K2.5")
                self.assertEqual(models[0]["releaseDate"], "2026-01-30")
                self.assertEqual(models[0]["releaseType"], "开放权重")
                # 只请求了 GitHub API，没有抓取仓库 HTML 页面
                self.assertEqual(
                    client.requested,
                    ["https://api.github.com/orgs/MoonshotAI/repos?sort=created&direction=desc&per_page=100"],
                )
            finally:
                for patch in patches:
                    patch.stop()

    def test_existing_model_from_github_repo_does_not_duplicate_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data = tmp_path / "data"
            data.mkdir()
            (data / "vendors.json").write_text(
                json.dumps(
                    [
                        {
                            "slug": "moonshot",
                            "name": "Moonshot AI",
                            "region": "中国",
                            "founded": "2023",
                            "website": "https://www.moonshot.cn",
                            "modelsPage": "https://platform.moonshot.cn/docs",
                            "summary": "s",
                            "highlights": [],
                            "sourceName": "n",
                            "sourceUrl": "https://platform.moonshot.cn/docs",
                        }
                    ],
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (data / "models.json").write_text(
                json.dumps(
                    [
                        {
                            "slug": "kimi-k2",
                            "name": "Kimi K2",
                            "vendor": "moonshot",
                            "releaseDate": "2025-07-11",
                            "summary": "既有简介",
                            "highlights": [],
                            "officialUrl": "https://platform.moonshot.cn/docs",
                            "sourceName": "n",
                        }
                    ],
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (data / "timeline.json").write_text(
                json.dumps(
                    [
                        {
                            "id": "moonshot-kimi-k2",
                            "name": "Kimi K2",
                            "vendor": "moonshot",
                            "date": "2025-07-11",
                            "summary": "既有",
                            "sourceName": "n",
                            "sourceUrl": "https://platform.moonshot.cn/docs",
                            "modelSlug": "kimi-k2",
                        }
                    ],
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            sources_file = tmp_path / "sources.json"
            sources_file.write_text(
                json.dumps(
                    {
                        "sources": [
                            {
                                "id": "moonshot-github",
                                "vendor": "moonshot",
                                "name": "Moonshot AI 官方 GitHub",
                                "url": "https://github.com/MoonshotAI",
                                "type": "github",
                                "org": "MoonshotAI",
                                "allowedHosts": ["github.com", "api.github.com"],
                                "backfill": {"limit": 40, "months": 36},
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            patches = [
                mock.patch.object(store, "VENDORS_FILE", data / "vendors.json"),
                mock.patch.object(store, "MODELS_FILE", data / "models.json"),
                mock.patch.object(store, "TIMELINE_FILE", data / "timeline.json"),
                mock.patch.object(store, "CHANGELOG_DIR", tmp_path / "changelog"),
                mock.patch.object(pipeline, "SOURCES_FILE", sources_file),
                mock.patch.object(pipeline, "STATE_FILE", tmp_path / "state.json"),
                mock.patch.object(pipeline, "PENDING_FILE", tmp_path / "pending.json"),
                mock.patch.object(pipeline, "REPORT_FILE", tmp_path / "report.json"),
                mock.patch.object(pipeline, "RANKINGS_FILE", tmp_path / "rankings.json"),
                mock.patch.object(pipeline, "BENCHMARKS_FILE", tmp_path / "benchmarks.json"),
            ]
            for patch in patches:
                patch.start()
            try:
                repo_list = [
                    {
                        "name": "Kimi-K2",
                        "full_name": "MoonshotAI/Kimi-K2",
                        "html_url": "https://github.com/MoonshotAI/Kimi-K2",
                        "description": "Kimi K2 is the large language model series developed by Moonshot AI team",
                        "created_at": "2025-07-03T10:00:00Z",
                    }
                ]
                client = _FakeClient(
                    {"https://api.github.com/orgs/MoonshotAI/repos?sort=created&direction=desc&per_page=100": json.dumps(repo_list)}
                )
                settings = config.Settings(use_ai=False, host_delay=0, max_retries=1, timeout=5)
                with mock.patch.object(pipeline, "HttpClient", return_value=client):
                    report = pipeline.run(settings, log=lambda *_: None)
                self.assertEqual(report.sources[0].candidates, 1)
                timeline = json.loads((data / "timeline.json").read_text(encoding="utf-8"))
                self.assertEqual(len(timeline), 1)
                # 只为既有模型补全字段，不新增模型，也不重复生成时间线事件
                self.assertFalse(any(change["action"] == "added" for change in report.changes))
            finally:
                for patch in patches:
                    patch.stop()


class ChineseTitleTest(unittest.TestCase):
    def test_english_titles_become_chinese_with_proper_nouns_kept(self):
        naming = __import__("collector.naming", fromlist=["*"])
        self.assertEqual(
            naming.build_chinese_title(
                vendor="openai",
                original_title="Introducing GPT-6.3 Astra",
                model_name="GPT-6.3 Astra",
                release_type="正式发布",
            ),
            "OpenAI 发布 GPT-6.3 Astra",
        )
        self.assertEqual(
            naming.build_chinese_title(
                vendor="alibaba",
                original_title="Qwen4-Max",
                model_name="Qwen4-Max",
                release_type="正式发布",
            ),
            "阿里发布 Qwen4-Max",
        )
        self.assertEqual(
            naming.build_chinese_title(
                vendor="minimax",
                original_title="MiniMax H3: An Open Model Breaking the Boundaries - MiniMax Research | MiniMax",
                model_name="MiniMax H3",
                release_type="开放权重",
                origin="github-repo",
            ),
            "MiniMax 开源 MiniMax H3",
        )
        self.assertEqual(
            naming.build_chinese_title(
                vendor="stability-ai",
                original_title="Stability AI launches SDXL 0.9: A Leap Forward in AI Image Generation",
                model_name="SDXL 0.9",
            ),
            "Stability AI 发布 SDXL 0.9",
        )
        self.assertEqual(
            naming.build_chinese_title(
                vendor="openai",
                original_title="OpenAI o3 / o4-mini",
                model_name="OpenAI o3",
            ),
            "OpenAI 发布 o3 / o4-mini",
        )
        self.assertEqual(
            naming.build_chinese_title(
                vendor="tencent",
                original_title="Hy4-preview",
                model_name="Hy4-preview",
                release_type="预览版",
                open_weights=True,
            ),
            "腾讯混元开源 Hy4-preview",
        )

    def test_chinese_title_preserved_and_entities_cleaned(self):
        naming = __import__("collector.naming", fromlist=["*"])
        self.assertEqual(
            naming.build_chinese_title(vendor="nvidia", original_title="NVIDIA 发布 Nemotron 4 开放模型家族"),
            "NVIDIA 发布 Nemotron 4 开放模型家族",
        )
        self.assertEqual(
            naming.build_chinese_title(
                vendor="stability-ai",
                original_title="Introducing Stable Diffusion 3.5 &mdash; Stability AI",
                model_name="Stable Diffusion 3.5",
                open_weights=True,
            ),
            "Stability AI 开源 Stable Diffusion 3.5",
        )

    def test_ai_title_guard(self):
        naming = __import__("collector.naming", fromlist=["*"])
        self.assertTrue(
            naming.acceptable_chinese_title(
                "OpenAI 发布 GPT-6.3 Astra", model_name="GPT-6.3 Astra", vendor="openai", source_text="Introducing GPT-6.3 Astra"
            )
        )
        self.assertFalse(naming.acceptable_chinese_title("Introducing GPT-6.3 Astra", model_name="GPT-6.3 Astra", vendor="openai"))
        self.assertFalse(
            naming.acceptable_chinese_title(
                "Anthropic 发布 OpenAI GPT-6.3 Astra", model_name="GPT-6.3 Astra", vendor="anthropic", source_text="Claude Opus 5"
            )
        )
        self.assertFalse(
            naming.acceptable_chinese_title(
                "OpenAI 重磅发布 GPT-6.3 Astra", model_name="GPT-6.3 Astra", vendor="openai", source_text="Introducing GPT-6.3 Astra"
            )
        )


class LeaderboardRefreshTest(unittest.TestCase):
    MODELS = [
        {"slug": "claude-fable-5-2", "name": "Claude Fable 5.2", "vendor": "anthropic"},
        {"slug": "gpt-6-2-astra", "name": "GPT-6.2 Astra", "vendor": "openai"},
        {"slug": "amazon-ergo-1-0", "name": "Amazon Ergo 1.0", "vendor": "amazon"},
        {"slug": "mistral-large-4", "name": "Mistral Large 4", "vendor": "mistral"},
    ]

    def _resolver(self):
        return leaderboard.ModelResolver(self.MODELS)

    def test_model_resolver_matches_aliases(self):
        resolver = self._resolver()
        self.assertEqual(resolver.resolve("ergo-1.0", "ergo-1.0")["slug"], "amazon-ergo-1-0")
        self.assertEqual(
            resolver.resolve("mistral-large-4-0", "mistral-large-4-0")["slug"], "mistral-large-4"
        )
        self.assertEqual(
            resolver.resolve("Claude Fable 5.2 (Max)")["slug"], "claude-fable-5-2"
        )
        self.assertEqual(resolver.vendor_name(self.MODELS[0]), "Anthropic")

    def test_parse_livebench_table(self):
        text = "model,coding,reasoning\nclaude-fable-5.2,79.2,88.8\nunknown-x,99,99\n"
        entries = leaderboard.parse_livebench_table(text, self._resolver(), ["coding"])
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["modelSlug"], "claude-fable-5-2")
        self.assertEqual(entries[0]["score"], 79.2)

    def test_parse_matharena_html(self):
        html = (
            '<tr class="model-row" data-model-name="gpt-6.2 astra (max)" data-open="no">'
            '<td class="rank">1</td>'
            '<td class="model-name"><a class="model-link" href="/models/x">GPT-6.2 Astra (max)</a></td>'
            "<td>OpenAI</td>"
            '<td class="right-row metric-bar-cell"><span class="metric-bar-value">'
            '86.4% <span class="small-ci" title="ci">±2.4%</span></span></td>'
            "<td>2026-12-11</td><td>no</td></tr>"
        )
        parsed = leaderboard.parse_matharena_html(html, self._resolver(), "2026-12-17")
        self.assertEqual(parsed.snapshot_date, "2026-12-11")
        self.assertEqual(parsed.entries[0]["modelSlug"], "gpt-6-2-astra")
        self.assertEqual(parsed.entries[0]["variant"], "max")
        self.assertEqual(parsed.entries[0]["score"], 86.4)
        self.assertEqual(parsed.entries[0]["ci"], "±2.4%")

    def test_parse_artificial_analysis_html(self):
        payload = {
            "initialModels": [
                {
                    "name": "Claude Fable 5.2 (Max)",
                    "suffix": "Max",
                    "deprecated": False,
                    "intelligenceIndex": 64.84,
                    "release": {"slug": "claude-fable-5-2"},
                },
                {
                    "name": "Old Model",
                    "suffix": "Max",
                    "deprecated": True,
                    "intelligenceIndex": 90,
                    "release": {"slug": "claude-fable-5-2"},
                },
                {
                    "name": "Unknown Model",
                    "suffix": None,
                    "deprecated": False,
                    "intelligenceIndex": 50,
                    "release": {"slug": "unknown-model"},
                },
            ]
        }
        decoded = f'0:{json.dumps({"initialModels": payload["initialModels"]}, ensure_ascii=False)}'
        html = f"<script>self.__next_f.push([1,{json.dumps(decoded, ensure_ascii=False)}])</script>"
        parsed = leaderboard.parse_artificial_analysis_html(
            html, self._resolver(), "2026-12-17"
        )
        self.assertEqual(parsed.snapshot_date, "2026-12-17")
        self.assertEqual(len(parsed.entries), 1)
        self.assertEqual(parsed.entries[0]["variant"], "Max")
        self.assertEqual(parsed.entries[0]["score"], 64.8)

    def test_parse_swebench_html_keeps_best_result(self):
        data = [
            {
                "name": "Verified",
                "results": [
                    {
                        "model_display": "Claude Fable 5.2",
                        "resolved": 80.0,
                        "date": "2026-12-01",
                    },
                    {
                        "model_display": "Claude Fable 5.2",
                        "resolved": 82.5,
                        "date": "2026-12-02",
                    },
                ],
            }
        ]
        html = (
            '<script type="application/json" id="leaderboard-data">'
            f"{json.dumps(data)}</script>"
        )
        parsed = leaderboard.parse_swebench_html(html, self._resolver(), "2026-12-17")
        self.assertEqual(parsed.snapshot_date, "2026-12-02")
        self.assertEqual(len(parsed.entries), 1)
        self.assertEqual(parsed.entries[0]["score"], 82.5)

    def test_parse_mmmu_json(self):
        payload = {
            "leaderboardData": [
                {
                    "info": {
                        "name": "Claude Fable 5.2 w/ tools",
                        "date": "2026-11-20",
                        "type": "proprietary",
                    },
                    "pro": {"overall": "78.4"},
                },
                {
                    "info": {
                        "name": "Human Expert (High)",
                        "date": "2026-11-20",
                        "type": "human_expert",
                    },
                    "pro": {"overall": "85.4"},
                },
            ]
        }
        parsed = leaderboard.parse_mmmu_json(payload, self._resolver(), "2026-12-17")
        self.assertEqual(parsed.snapshot_date, "2026-11-20")
        self.assertEqual(len(parsed.entries), 1)
        self.assertEqual(parsed.entries[0]["modelSlug"], "claude-fable-5-2")
        self.assertEqual(parsed.entries[0]["note"], "工具辅助结果")

    def test_refresh_keeps_stale_failed_and_unsupported(self):
        rankings = {
            "updatedAt": "2026-12-11",
            "note": "n",
            "categories": [
                {"id": "math", "snapshotDate": "2026-12-11"},
                {"id": "agentic", "snapshotDate": "2026-11-30"},
                {"id": "arena", "snapshotDate": "2026-12-11"},
                {"id": "coding", "snapshotDate": "2026-11-06"},
            ],
        }
        old_math = [{"model": "旧数学", "vendor": "Google", "score": 1, "modelSlug": "old-math"}]
        old_agentic = [{"model": "旧智能体", "vendor": "OpenAI", "score": 2, "modelSlug": "old-agentic"}]
        old_arena = [{"model": "旧竞技场", "vendor": "OpenAI", "score": 3, "modelSlug": "old-arena"}]
        old_coding = [{"model": "旧编程", "vendor": "OpenAI", "score": 4, "modelSlug": "old-coding"}]
        benchmarks = {
            "math": old_math,
            "agentic": old_agentic,
            "arena": old_arena,
            "coding": old_coding,
        }

        def fresh_math(_ctx):
            return leaderboard.ParsedCategory(
                [{"model": "GPT-6.2 Astra", "vendor": "OpenAI", "score": 90, "modelSlug": "gpt-6-2-astra"}],
                "2026-12-14",
            )

        def stale_agentic(_ctx):
            return leaderboard.ParsedCategory(
                [{"model": "GPT-6.2 Astra", "vendor": "OpenAI", "score": 80, "modelSlug": "gpt-6-2-astra"}],
                "2026-02-17",
            )

        def failing_coding(_ctx):
            raise RuntimeError("网络超时")

        with mock.patch.dict(
            leaderboard.CATEGORY_ADAPTERS,
            {"math": fresh_math, "agentic": stale_agentic, "coding": failing_coding},
            clear=True,
        ):
            outcome = leaderboard.refresh_leaderboard(
                rankings, benchmarks, self.MODELS, client=None, today="2026-12-17", log=lambda *_: None
            )

        status = {item["id"]: item for item in outcome.categories}
        self.assertEqual(status["math"]["status"], "updated")
        self.assertEqual(status["agentic"]["status"], "stale")
        self.assertEqual(status["arena"]["status"], "unsupported")
        self.assertEqual(status["coding"]["status"], "failed")
        self.assertTrue(outcome.changed)
        self.assertEqual(outcome.updated_at, "2026-12-14")
        self.assertEqual(outcome.benchmarks["math"][0]["modelSlug"], "gpt-6-2-astra")
        self.assertEqual(outcome.benchmarks["agentic"], old_agentic)
        self.assertEqual(outcome.benchmarks["arena"], old_arena)
        self.assertEqual(outcome.benchmarks["coding"], old_coding)


class HealthTest(unittest.TestCase):
    def test_transient_errors_do_not_count_as_unusable(self):
        self.assertTrue(health.is_transient_error("FetchError: URLError: <urlopen error timed out>"))
        self.assertTrue(health.is_transient_error("FetchError: HTTP 503: https://x"))
        self.assertFalse(health.is_transient_error("不支持的配置项: allowUrlPrefix"))

    def test_failing_unstable_and_undated_classification(self):
        now = health.datetime.now(health.timezone.utc)
        at = now.isoformat().replace("+00:00", "Z")
        unhealthy = {
            "consecutiveFailures": 5,
            "runs": [{"at": at, "status": "error", "unusable": True, "undated": 0}],
        }
        self.assertEqual(health.compute_health(unhealthy, now)["status"], "failing")

        unstable = {
            "consecutiveFailures": 0,
            "runs": [
                {"at": at, "status": "error", "unusable": True, "undated": 0} for _ in range(5)
            ]
            + [{"at": at, "status": "ok", "unusable": False, "undated": 0} for _ in range(45)],
        }
        issues = health.compute_health(unstable, now)["issues"]
        self.assertIn("unstable", issues)

        undated = {
            "consecutiveFailures": 0,
            "runs": [{"at": at, "status": "ok", "unusable": False, "undated": 2}],
        }
        self.assertIn("undated", health.compute_health(undated, now)["issues"])

        clean = {
            "consecutiveFailures": 1,
            "runs": [{"at": at, "status": "error", "unusable": False, "undated": 0}],
        }
        self.assertEqual(health.compute_health(clean, now)["status"], "ok")


if __name__ == "__main__":
    unittest.main()
