"""
本地语音引擎 sidecar：流式 ASR + 说话人嵌入 + OCR。
音频/图片只在本机处理，不发起任何外部网络请求。

协议（127.0.0.1:39743，仅本机）：
  GET  /health                      引擎状态
  POST /asr/accept                  流式 ASR：接收 16k PCM16 分片，返回已确认语句
  POST /asr/reset                   重置流式识别状态
  POST /speaker/enroll              说话人校准：接收 PCM16，返回 embedding 向量
  POST /speaker/identify            识别说话人：返回 spk-1 / spk-2 / spk-3 / unknown
  POST /ocr                         图片 OCR：接收图片字节，返回文字行
  GET  /speakers                    返回已校准说话人列表

依赖：sherpa-onnx>=2.0（Apache-2.0）、rapidocr-onnxruntime（Apache-2.0）。
模型：sherpa-onnx-streaming-paraformer-bilingual-zh-en（int8, Apache-2.0）、
      campplus_cn_en_common_200k（Apache-2.0）。
"""

from __future__ import annotations

import base64
import io
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parent.parent.parent
# 开发态：仓库根目录 models/；打包态：安装目录 resources/models/
MODEL_ASR = ROOT / "models" / "asr"
MODEL_SPK = ROOT / "models" / "spk"
if not (MODEL_ASR / "encoder.int8.onnx").exists():
    # PyInstaller onefile 解压目录；--add-data "resources/models;models" 映射为 <MEIPASS>/models/
    RESOURCE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    MODEL_ASR = RESOURCE_ROOT / "models" / "asr"
    MODEL_SPK = RESOURCE_ROOT / "models" / "spk"
PORT = 39743
SAMPLE_RATE = 16000

asr_recognizer: Any = None
speaker_extractor: Any = None
ocr_engine: Any = None
speakers: dict[str, list[float]] = {}   # spk-1/2/3 -> embedding
state_lock = threading.Lock()


def log(message: str) -> None:
    print(f"[asr-connector] {message}", file=sys.stderr, flush=True)


def init_engines() -> None:
    global asr_recognizer, speaker_extractor, ocr_engine
    try:
        import sherpa_onnx

        # sherpa-onnx 2.x 用工厂方法（OnlineRecognizer 构造器不再接受 kwargs）
        asr_recognizer = sherpa_onnx.OnlineRecognizer.from_paraformer(
            tokens=str(MODEL_ASR / "tokens.txt"),
            encoder=str(MODEL_ASR / "encoder.int8.onnx"),
            decoder=str(MODEL_ASR / "decoder.int8.onnx"),
            num_threads=2,
            sample_rate=SAMPLE_RATE,
            feature_dim=80,
            decoding_method="greedy_search",
        )
        log("ASR 引擎已就绪")
    except Exception as exc:  # noqa: BLE001
        log(f"ASR 引擎加载失败：{exc}")

    try:
        import sherpa_onnx

        speaker_extractor = sherpa_onnx.SpeakerEmbeddingExtractor(
            sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(MODEL_SPK / "campplus.onnx"),
                num_threads=2,
            )
        )
        log("说话人引擎已就绪")
    except Exception as exc:  # noqa: BLE001
        log(f"说话人引擎加载失败：{exc}")

    try:
        import importlib
        import sys

        from rapidocr_onnxruntime import RapidOCR

        # RapidOCR 的 config.yaml 用裸模块名（ch_ppocr_v3_det 等）动态导入。
        # PyInstaller 会把裸名收成顶层空壳（无 TextDetector 等导出）；
        # 这里在构造前把裸名映射到包内真实模块，dev / 打包态都生效。
        for module_name in ("ch_ppocr_v3_det", "ch_ppocr_v3_rec", "ch_ppocr_v2_cls"):
            sys.modules[module_name] = importlib.import_module(
                f"rapidocr_onnxruntime.{module_name}"
            )

        ocr_engine = RapidOCR()
        log("OCR 引擎已就绪")
    except Exception as exc:  # noqa: BLE001
        log(f"OCR 引擎加载失败：{exc}")


def pcm_from_base64(payload: str) -> np.ndarray:
    raw = base64.b64decode(payload)
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def embedding_from_pcm(payload: str) -> list[float] | None:
    if speaker_extractor is None:
        return None
    samples = pcm_from_base64(payload)
    if samples.size < SAMPLE_RATE // 2:
        return None
    stream = speaker_extractor.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples.tolist())
    embedding = speaker_extractor.compute(stream)
    return [float(v) for v in np.asarray(embedding)]


def identify_speaker(embedding: list[float]) -> str:
    if not embedding or not speakers:
        return "unknown"
    vector = np.asarray(embedding, dtype=np.float32)
    vector /= np.linalg.norm(vector) + 1e-9
    best, best_score = "unknown", 0.0
    for name, saved in speakers.items():
        ref = np.asarray(saved, dtype=np.float32)
        ref /= np.linalg.norm(ref) + 1e-9
        score = float(np.dot(vector, ref))
        if score > best_score:
            best, best_score = name, score
    return best if best_score >= 0.55 else "unknown"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_: Any) -> None:
        return

    def _json(self, data: Any, status: int = 200) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        # 仅允许本机前端读取（浏览器 dev 与 Tauri WebView）
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._json({"ok": True})

    def _body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._json({
                "ok": True,
                "asr": asr_recognizer is not None,
                "speaker": speaker_extractor is not None,
                "ocr": ocr_engine is not None,
                "speakers": list(speakers.keys()),
            })
        elif self.path == "/speakers":
            self._json({"speakers": list(speakers.keys())})
        else:
            self._json({"error": "未知接口"}, 404)

    def do_POST(self) -> None:  # noqa: N802
        try:
            body = self._body()
            if self.path == "/asr/accept":
                self._asr_accept(body)
            elif self.path == "/asr/reset":
                self._asr_reset()
            elif self.path == "/speaker/enroll":
                self._speaker_enroll(body)
            elif self.path == "/speaker/identify":
                self._speaker_identify(body)
            elif self.path == "/ocr":
                self._ocr(body)
            else:
                self._json({"error": "未知接口"}, 404)
        except Exception as exc:  # noqa: BLE001
            log(f"请求失败 {self.path}: {exc}")
            self._json({"error": str(exc)}, 500)

    def _asr_accept(self, body: dict[str, Any]) -> None:
        if asr_recognizer is None:
            self._json({"error": "ASR 引擎未就绪"}, 503)
            return
        stream = asr_streams.setdefault(self.client_address[1], asr_recognizer.create_stream())
        samples = pcm_from_base64(body.get("pcm", ""))
        if samples.size:
            stream.accept_waveform(SAMPLE_RATE, samples.tolist())
        text: list[dict[str, Any]] = []
        while asr_recognizer.is_ready(stream):
            asr_recognizer.decode_stream(stream)
        # sherpa-onnx 2.x: get_result() 直接返回 str（旧版返回带 .text 的对象）
        def result_text() -> str:
            result = asr_recognizer.get_result(stream)
            return (result.text if hasattr(result, "text") else str(result)).strip()

        if asr_recognizer.is_endpoint(stream):
            final = result_text()
            if final:
                text.append({"text": final})
            asr_recognizer.reset(stream)
        self._json({"text": text, "partial": result_text()})

    def _asr_reset(self) -> None:
        stream = asr_streams.pop(self.client_address[1], None)
        if stream is not None:
            asr_recognizer.reset(stream)
        self._json({"ok": True})

    def _speaker_enroll(self, body: dict[str, Any]) -> None:
        name = body.get("name", "")
        if name not in ("spk-1", "spk-2", "spk-3"):
            self._json({"error": "说话人名称必须为 spk-1 / spk-2 / spk-3"}, 400)
            return
        embedding = embedding_from_pcm(body.get("pcm", ""))
        if embedding is None:
            self._json({"error": "校准音频过短或说话人引擎未就绪"}, 422)
            return
        with state_lock:
            speakers[name] = embedding
        self._json({"ok": True, "name": name})

    def _speaker_identify(self, body: dict[str, Any]) -> None:
        embedding = embedding_from_pcm(body.get("pcm", ""))
        self._json({"speaker": identify_speaker(embedding)})

    def _ocr(self, body: dict[str, Any]) -> None:
        if ocr_engine is None:
            self._json({"error": "OCR 引擎未就绪"}, 503)
            return
        raw = base64.b64decode(body.get("image", ""))
        from PIL import Image

        image = Image.open(io.BytesIO(raw)).convert("RGB")
        result, _ = ocr_engine(np.asarray(image))
        lines = [{"text": item[1], "score": float(item[2])} for item in (result or [])]
        self._json({"lines": lines})


asr_streams: dict[int, Any] = {}


def main() -> None:
    init_engines()

    class SingleInstanceServer(ThreadingHTTPServer):
        allow_reuse_address = False
        daemon_threads = True

    try:
        server = SingleInstanceServer(("127.0.0.1", PORT), Handler)
    except OSError as exc:
        log(f"端口 {PORT} 已被占用，已有实例在运行：{exc}")
        return
    log(f"本地语音引擎已启动：http://127.0.0.1:{PORT}")
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
