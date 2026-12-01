import os
import unittest
from unittest.mock import patch

from backend.src.settings import BACKEND, EXAMPLES, Settings


class SettingsTests(unittest.TestCase):
    def test_defaults_and_ai_port_override(self):
        with patch.dict(os.environ, {}, clear=True):
            settings = Settings.from_env()
            self.assertEqual((settings.port, settings.ai_host, settings.ai_port, settings.ai_timeout),
                             (4310, "127.0.0.1", 4311, 1))
            self.assertEqual(settings.db_path, BACKEND / ".qa-relay/events.sqlite3")
            self.assertEqual(settings.evidence_dir, EXAMPLES / "evidence")
            os.environ["QA_AI_PORT"] = "4321"
            self.assertEqual(Settings.from_env().ai_port, 4321)
            os.environ["QA_AI_URL"] = "http://localhost:4322/v1/summaries"
            self.assertEqual(Settings.from_env().ai_port, 4322)

    def test_invalid_service_addresses_and_deadlines_are_classified_on_startup(self):
        for key, value in (("QA_BACKEND_PORT", "65536"), ("QA_AI_PORT", "0"),
                           ("QA_AI_TIMEOUT_MS", "0"), ("QA_AI_URL", "https://example.invalid/")):
            with self.subTest(key=key), patch.dict(os.environ, {key: value}, clear=True):
                with self.assertRaises(ValueError):
                    Settings.from_env()

    def test_ai_setting_only_accepts_explicit_zero_or_one(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIs(Settings.from_env().ai_enabled, True)
            for value, expected in (("0", False), ("1", True)):
                os.environ["QA_AI_ENABLED"] = value
                self.assertIs(Settings.from_env().ai_enabled, expected)
            for invalid in ("", "true", "false", "2", "01", " 0", "１"):
                with self.subTest(invalid=invalid):
                    os.environ["QA_AI_ENABLED"] = invalid
                    with self.assertRaisesRegex(ValueError, "QA_AI_ENABLED"):
                        Settings.from_env()
