"""采集程序单元测试：python -m unittest discover -s tests -v"""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from collector import config, dedupe, extract, filters, pipeline, sources, store, utils, validate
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


if __name__ == "__main__":
    unittest.main()
