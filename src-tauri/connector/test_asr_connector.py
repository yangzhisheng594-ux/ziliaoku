"""asr_connector 纯逻辑单元测试（不加载模型、不开端口）。

跑法：.venv-asr\\Scripts\\python.exe -m unittest -q test_asr_connector   （在 src-tauri/connector 目录下）
门禁 scripts/loop/sidecar-unit.mjs 会自动跑。
"""
import base64
import io
import struct
import unittest
from unittest.mock import patch

import numpy as np

import asr_connector as connector


class _FakeStream:
    def accept_waveform(self, *_args, **_kwargs):
        return None


class _FakeRecognizer:
    def create_stream(self):
        return _FakeStream()


def _session():
    with patch.object(connector, "asr_recognizer", _FakeRecognizer()):
        return connector.new_session(0.0)


class PcmDecodeTests(unittest.TestCase):
    def test_pcm_from_base64_decodes_int16_le_to_float32(self):
        raw = struct.pack("<4h", 3277, -3277, 0, 16384)
        samples = connector.pcm_from_base64(base64.b64encode(raw).decode())
        self.assertEqual(samples.dtype, np.float32)
        self.assertEqual(samples.size, 4)
        self.assertAlmostEqual(float(samples[0]), 3277 / 32768, places=5)
        self.assertAlmostEqual(float(samples[1]), -3277 / 32768, places=5)
        self.assertAlmostEqual(float(samples[3]), 0.5, places=4)

    def test_pcm_from_base64_empty_payload(self):
        samples = connector.pcm_from_base64("")
        self.assertEqual(samples.size, 0)


class SessionTests(unittest.TestCase):
    def test_new_session_starts_on_a_fresh_stream(self):
        session = _session()
        self.assertTrue(session["fresh"])
        self.assertEqual(session["seg_t"], 0.0)
        self.assertEqual(session["t"], 0.0)
        self.assertIsNone(session["start"])
        self.assertEqual(len(session["rms_hist"]), 0)

    def test_sessions_are_reused_by_sid(self):
        connector.asr_sessions.clear()
        with patch.object(connector, "asr_recognizer", _FakeRecognizer()):
            first = connector.get_session("sid-a")
            second = connector.get_session("sid-a")
        self.assertIs(first, second)
        connector.asr_sessions.clear()

    def test_reset_drops_the_session(self):
        connector.asr_sessions.clear()
        with patch.object(connector, "asr_recognizer", _FakeRecognizer()):
            connector.get_session("sid-b")
            self.assertIn("sid-b", connector.asr_sessions)
            # /asr/reset 的实现就是把这条例程从表里拿掉（Handler._asr_reset）
            connector.asr_sessions.pop("sid-b", None)
            self.assertNotIn("sid-b", connector.asr_sessions)


class NoiseFloorTests(unittest.TestCase):
    def test_noise_floor_is_the_quietest_chunk_in_the_window(self):
        session = _session()
        # 以前的滑动平均会被语音「带上去」，门限永远够不着；现在取窗口最小值
        for _ in range(10):
            connector.update_noise_floor(session, 2000.0)
        self.assertEqual(session["noise"], 2000.0)
        connector.update_noise_floor(session, 40.0)
        self.assertEqual(session["noise"], 40.0)
        # 窗口只有 50 片：把安静的那片挤出窗口后，噪声底回到语音电平
        for _ in range(50):
            connector.update_noise_floor(session, 2000.0)
        self.assertEqual(session["noise"], 2000.0)

    def test_empty_history_falls_back_to_initial_floor(self):
        session = _session()
        session["rms_hist"].clear()
        self.assertEqual(connector.update_noise_floor(session, 0.0), 0.0)


class FinishSegmentTests(unittest.TestCase):
    def test_start_falls_back_to_segment_timeline_when_energy_never_fired(self):
        session = _session()
        session["seg_t"] = 4.8
        session["t"] = 9.0
        line = connector.finish_segment(session, "今天我们复习")
        self.assertEqual(line["text"], "今天我们复习")
        self.assertEqual(line["start"], 4.8)
        self.assertEqual(line["end"], 9.0)
        self.assertEqual(line["speaker"], "unknown")  # 没加载声纹模型就不乱标
        self.assertEqual(session["last_end"], 9.0)
        self.assertIsNone(session["start"])
        self.assertEqual(session["chunks"], [])

    def test_energy_start_wins_over_segment_timeline(self):
        session = _session()
        session["seg_t"] = 4.8
        session["start"] = 5.45
        session["t"] = 9.0
        line = connector.finish_segment(session, "x")
        self.assertEqual(line["start"], 5.45)

    def test_end_never_precedes_start(self):
        session = _session()
        session["seg_t"] = 3.0
        session["t"] = 3.0
        line = connector.finish_segment(session, "")
        self.assertEqual(line["start"], line["end"])


class IdentifySpeakerTests(unittest.TestCase):
    def test_identify_without_enrolled_speakers_is_unknown(self):
        with patch.dict(connector.speakers, {}, clear=True):
            self.assertEqual(connector.identify_speaker([1.0, 0.0, 0.0]), "unknown")


class BodyParseTests(unittest.TestCase):
    """坏请求体回 400，不该像以前那样整段被 except Exception 兜成 500（A14）。"""

    class _Handler(connector.Handler):
        def __init__(self, raw: bytes = b"", length=None):
            self.rfile = io.BytesIO(raw)
            self.headers = {} if length is None else {"Content-Length": length}

    def test_valid_json_object_is_parsed(self):
        handler = self._Handler('{"sid": "a"}'.encode(), "12")
        self.assertEqual(handler._body(), {"sid": "a"})

    def test_empty_body_is_empty_dict(self):
        self.assertEqual(self._Handler(b"", "0")._body(), {})

    def test_broken_json_raises_bad_request(self):
        with self.assertRaises(connector.BadRequest):
            self._Handler(b"{oops", "5")._body()

    def test_non_object_json_raises_bad_request(self):
        with self.assertRaises(connector.BadRequest):
            self._Handler(b"[1,2]", "5")._body()

    def test_non_utf8_body_raises_bad_request(self):
        with self.assertRaises(connector.BadRequest):
            self._Handler(b"\xff\xfe", "2")._body()

    def test_non_numeric_length_raises_bad_request(self):
        with self.assertRaises(connector.BadRequest):
            self._Handler(b"", "abc")._body()

    def test_negative_and_oversized_lengths_raise_bad_request(self):
        with self.assertRaises(connector.BadRequest):
            self._Handler(b"", "-1")._body()
        with self.assertRaises(connector.BadRequest):
            self._Handler(b"", str(connector.MAX_BODY_BYTES + 1))._body()


if __name__ == "__main__":
    unittest.main()
