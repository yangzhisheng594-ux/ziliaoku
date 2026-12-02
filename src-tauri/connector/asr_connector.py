"""
本地语音引擎 sidecar：流式 ASR + 说话人区分 + OCR。
音频/图片只在本机处理，不发起任何外部网络请求。

协议（127.0.0.1:39743，仅本机）：
  GET  /health                      引擎状态（含实例号、进程号、构建信息）
  POST /asr/accept                  流式 ASR：接收 16k PCM16 分片，返回已确认语句（带起止时间与说话人）
  POST /asr/flush                   把缓冲里没说完的半句立刻定稿（暂停/结束时调用）
  POST /asr/reset                   结束这条识别流并释放
  POST /speaker/enroll              说话人校准：接收 PCM16，返回 embedding 向量（保留给外部调用）
  POST /speaker/identify            识别说话人（保留给外部调用）
  POST /ocr                         图片 OCR：接收图片字节，返回文字行
  GET  /speakers                    返回已校准说话人列表
  POST /shutdown                    结束本引擎进程（主程序启动时清掉残留的旧实例用）

模型：sherpa-onnx-streaming-paraformer-zh-en（int8，实际按 zipformer2-ctc 流式接口加载）、
      3D-Speaker CAM++（说话人音色）。
"""

from __future__ import annotations

import base64
import ctypes
import io
import json
import os
import re
import sys
import threading
import time
from collections import deque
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
# 单次请求体上限：正常分片只有几十 KB，超过这个数基本是坏请求或误用
MAX_BODY_BYTES = 8 * 1024 * 1024


class BadRequest(Exception):
    """客户端把请求发坏了：回 400，不当前端 500 处理。"""

# 构建信息由打包脚本生成（build_info.py）；开发态没有这个文件就是空
BUILD_TAG = ""
SOURCE_SHA256 = ""
try:
    from build_info import BUILD_TAG, SOURCE_SHA256  # type: ignore # noqa: F401
except Exception:  # noqa: BLE001
    pass

# 主程序启动引擎时通过环境变量告知自己的进程号：主程序没了，引擎必须自己退出。
# 否则主程序被强制结束/崩溃后，引擎会变成孤儿进程一直占着端口，
# 下次启动的新引擎因端口冲突起不来，前端一直在跟一份旧代码、旧模型的进程说话。
OWNER_PID = int(os.environ.get("ZILIAOKU_PARENT_PID", "0") or 0)
INSTANCE = os.environ.get("ZILIAOKU_INSTANCE", "") or f"py-{os.getpid()}-{int(time.time())}"

# 只允许应用自己的页面来源访问：任何网页都不能借用户的浏览器调用本机引擎
ALLOWED_ORIGIN = re.compile(r"^(https?://(tauri\.localhost|localhost|127\.0\.0\.1)(:\d+)?|tauri://localhost)$")

asr_recognizer: Any = None
speaker_extractor: Any = None
ocr_engine: Any = None
speakers: dict[str, list[float]] = {}   # spk-1/2/3 -> embedding（手动校准用的全局表）
state_lock = threading.Lock()
# 每个录音会话一条流：{sid: session}。旧实现用 client_address[1] 做 key，
# 浏览器 keep-alive 复用同一端口时不同录音会串流。
asr_sessions: dict[str, dict[str, Any]] = {}
session_lock = threading.Lock()
SESSION_IDLE_SECONDS = 600
MIN_SPEAKER_SAMPLES = int(SAMPLE_RATE * 1.0)   # 说话人判定至少 1s，否则 embedding 不可靠
NEW_SPEAKER_SAMPLES = int(SAMPLE_RATE * 1.6)   # 更长的音频才允许「新出现一个说话人」，避免噪声被立成一个说话人
SPEAKER_MATCH_THRESHOLD = 0.60
MAX_SESSION_SPEAKERS = 6
INIT_NOISE_FLOOR = 200.0


def log(message: str) -> None:
    stream = sys.stderr
    if stream is not None:
        print(f"[asr-connector] {message}", file=stream, flush=True)


def new_session(now: float) -> dict[str, Any]:
    return {
        "stream": asr_recognizer.create_stream(),
        "lock": threading.Lock(),
        "seen": now,
        "t": 0.0,                 # 已送入的音频秒数（这条录音自己的时间轴）
        "seg_t": 0.0,             # 当前这句话的流起点（时间轴秒）
        "fresh": True,            # 流刚建好/刚重置，下一片音频就是这句的开头
        "chunks": [],             # 当前这句话的音频（定稿后清空），用来判断说话人
        "start": None,            # 当前这句话第一个有声片的时间
        "last_end": 0.0,          # 上一句结束的时间
        "noise": INIT_NOISE_FLOOR,  # 噪声底（RMS，16 位整数量纲）
        "rms_hist": deque(maxlen=50),  # 最近 50 片（约 15 秒）的能量，取最小值当噪声底
        "voices": [],             # 这次录音里出现过的说话人：[{"speaker","centroid","weight"}]
    }


def get_session(sid: str) -> dict[str, Any]:
    now = time.time()
    with session_lock:
        stale = [key for key, item in asr_sessions.items() if now - item["seen"] > SESSION_IDLE_SECONDS]
        for key in stale:
            asr_sessions.pop(key, None)
        session = asr_sessions.get(sid)
        if session is None:
            session = new_session(now)
            asr_sessions[sid] = session
        session["seen"] = now
        return session


def start_owner_watchdog() -> None:
    """盯着主程序：主程序一退出，引擎立刻自己收摊。"""
    if os.name != "nt":
        parent = os.getppid()

        def watch_posix() -> None:
            while True:
                time.sleep(2)
                if os.getppid() != parent:
                    log("主程序已退出，本地语音引擎随之退出")
                    os._exit(0)

        threading.Thread(target=watch_posix, daemon=True).start()
        return

    pid = OWNER_PID or os.getppid()
    if pid <= 0:
        return

    from ctypes import wintypes

    kernel32 = ctypes.windll.kernel32
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    # SYNCHRONIZE：只为了等它结束，不读不写它的任何东西
    handle = kernel32.OpenProcess(0x00100000, False, pid)
    if not handle:
        log(f"主程序（pid {pid}）已经不在，引擎不启动")
        os._exit(0)

    def watch_windows() -> None:
        kernel32.WaitForSingleObject(wintypes.HANDLE(handle), 0xFFFFFFFF)
        log("主程序已退出，本地语音引擎随之退出")
        os._exit(0)

    threading.Thread(target=watch_windows, daemon=True).start()


def init_engines() -> None:
    global asr_recognizer, speaker_extractor, ocr_engine
    try:
        import sherpa_onnx

        # sherpa-onnx 2.x 用工厂方法（OnlineRecognizer 构造器不再接受 kwargs）
        # enable_endpoint_detection 必须显式打开：关着的时候 is_endpoint 永远为 False，
        # 已确认语句永远不会吐出来，界面上只滚动一段越来越长的 partial。
        asr_recognizer = sherpa_onnx.OnlineRecognizer.from_paraformer(
            tokens=str(MODEL_ASR / "tokens.txt"),
            encoder=str(MODEL_ASR / "encoder.int8.onnx"),
            decoder=str(MODEL_ASR / "decoder.int8.onnx"),
            num_threads=2,
            sample_rate=SAMPLE_RATE,
            feature_dim=80,
            # 这个模型在 sherpa-onnx 里按 zipformer2-ctc 流式加载，只支持贪心解码；
            # 工厂方法也没有 beam search 的参数，实测与默认一致。
            decoding_method="greedy_search",
            enable_endpoint_detection=True,
            # 课件/讲课的停顿通常在 1~2 秒：1.5s 断句比默认 2.4s 更贴合中文课堂，
            # 又不会像 1.0s 那样把句子切碎。
            rule1_min_trailing_silence=1.5,
            rule2_min_trailing_silence=1.0,
            rule3_min_utterance_length=15.0,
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
    raw = base64.b64decode(payload or "")
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def unit_vector(values: Any) -> np.ndarray:
    vector = np.asarray(values, dtype=np.float32)
    return vector / (np.linalg.norm(vector) + 1e-9)


def embedding_from_pcm(samples: np.ndarray) -> np.ndarray | None:
    if speaker_extractor is None or samples.size < MIN_SPEAKER_SAMPLES:
        return None
    stream = speaker_extractor.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples.tolist())
    return unit_vector(speaker_extractor.compute(stream))


def embedding_from_base64(payload: str) -> list[float] | None:
    embedding = embedding_from_pcm(pcm_from_base64(payload))
    return None if embedding is None else [float(v) for v in embedding]


def identify_speaker(embedding: list[float]) -> str:
    if not embedding or not speakers:
        return "unknown"
    vector = unit_vector(embedding)
    best, best_score = "unknown", 0.0
    for name, saved in speakers.items():
        score = float(np.dot(vector, unit_vector(saved)))
        if score > best_score:
            best, best_score = name, score
    return best if best_score >= 0.55 else "unknown"


def label_speaker(session: dict[str, Any], samples: np.ndarray) -> str:
    """按音色判断这句话是谁说的：和这次录音里已出现的说话人比对，像就归过去，不像才新立一个。

    没有任何「按停顿轮换」之类的猜测——同一停顿间隔既可能是换人，也可能只是老师换气。
    """
    embedding = embedding_from_pcm(samples)
    if embedding is None:
        return "unknown"
    voices = session["voices"]
    best, best_score = None, -1.0
    for voice in voices:
        score = float(np.dot(embedding, unit_vector(voice["centroid"])))
        if score > best_score:
            best, best_score = voice, score
    if best is not None and best_score >= SPEAKER_MATCH_THRESHOLD:
        weight = best["weight"]
        best["centroid"] = ((np.asarray(best["centroid"]) * weight + embedding) / (weight + 1)).tolist()
        best["weight"] = weight + 1
        return str(best["speaker"])
    # 太短的一句话不足以证明「来了个新人」，宁可先不标
    if samples.size < NEW_SPEAKER_SAMPLES or len(voices) >= MAX_SESSION_SPEAKERS:
        return "unknown"
    name = f"spk-{len(voices) + 1}"
    voices.append({"speaker": name, "centroid": embedding.tolist(), "weight": 1})
    return name


def result_text(recognizer: Any, stream: Any) -> str:
    # sherpa-onnx 2.x: get_result() 直接返回 str（旧版返回带 .text 的对象）
    result = recognizer.get_result(stream)
    return (result.text if hasattr(result, "text") else str(result)).strip()


def update_noise_floor(session: dict[str, Any], rms: float) -> float:
    """噪声底 = 最近 ~15 秒里最安静的那一片（最小值统计）。

    以前用「慢慢往上爬的滑动平均」，说话时它会爬到语音电平附近，
    门限就永远够不着，能量判句首等于失效。
    """
    session["rms_hist"].append(rms)
    session["noise"] = min(session["rms_hist"]) if session["rms_hist"] else INIT_NOISE_FLOOR
    return float(session["noise"])


def finish_segment(session: dict[str, Any], text: str) -> dict[str, Any]:
    """一句话定稿：记下它的起止时间（这条录音的时间轴，秒）和说话人。"""
    start = session["start"] if session["start"] is not None else session["seg_t"]
    end = session["t"]
    audio = np.concatenate(session["chunks"]) if session["chunks"] else np.zeros(0, dtype=np.float32)
    session["chunks"] = []
    session["start"] = None
    session["last_end"] = end
    return {
        "text": text,
        "start": round(start, 2),
        "end": round(end, 2),
        "speaker": label_speaker(session, audio),
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def log_message(self, *_: Any) -> None:
        return

    def _cors(self) -> None:
        origin = self.headers.get("Origin", "")
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin if ALLOWED_ORIGIN.match(origin) else "null")
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Ziliaoku-Instance")

    def _json(self, data: Any, status: int = 200) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _forbidden_if_cross_site(self) -> bool:
        origin = self.headers.get("Origin", "")
        if origin and not ALLOWED_ORIGIN.match(origin):
            self._json({"error": "只允许资料哭应用自身访问本机引擎"}, 403)
            return True
        return False

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _body(self) -> dict[str, Any]:
        # 坏请求统一抛 BadRequest（400）：以前直接把 json 异常抛给外层，
        # 客户端拿到的是 500 + Python 堆栈文案（A14）。
        raw_length = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_length)
        except (TypeError, ValueError):
            raise BadRequest("Content-Length 不是数字")
        if length < 0:
            raise BadRequest("Content-Length 不能是负数")
        if length > MAX_BODY_BYTES:
            raise BadRequest("请求体太大")
        if not length:
            return {}
        try:
            text = self.rfile.read(length).decode("utf-8")
        except UnicodeDecodeError:
            raise BadRequest("请求体不是 UTF-8")
        try:
            body = json.loads(text)
        except json.JSONDecodeError:
            raise BadRequest("请求体不是合法 JSON")
        if not isinstance(body, dict):
            raise BadRequest("请求体必须是 JSON 对象")
        return body

    def do_GET(self) -> None:  # noqa: N802
        if self._forbidden_if_cross_site():
            return
        if self.path == "/health":
            self._json({
                "ok": True,
                "asr": asr_recognizer is not None,
                "speaker": speaker_extractor is not None,
                "ocr": ocr_engine is not None,
                "speakers": list(speakers.keys()),
                "instance": INSTANCE,
                "pid": os.getpid(),
                "owner": OWNER_PID,
                "build": BUILD_TAG,
                "source": SOURCE_SHA256,
            })
        elif self.path == "/speakers":
            self._json({"speakers": list(speakers.keys())})
        else:
            self._json({"error": "未知接口"}, 404)

    def do_POST(self) -> None:  # noqa: N802
        if self._forbidden_if_cross_site():
            return
        try:
            body = self._body()
            if self.path == "/asr/accept":
                self._asr_accept(body)
            elif self.path == "/asr/flush":
                self._asr_flush(body)
            elif self.path == "/asr/reset":
                self._asr_reset(body)
            elif self.path == "/speaker/enroll":
                self._speaker_enroll(body)
            elif self.path == "/speaker/identify":
                self._speaker_identify(body)
            elif self.path == "/ocr":
                self._ocr(body)
            elif self.path == "/shutdown":
                self._shutdown()
            else:
                self._json({"error": "未知接口"}, 404)
        except BadRequest as exc:
            log(f"请求不合法 {self.path}: {exc}")
            self._json({"error": str(exc)}, 400)
        except (KeyError, TypeError, ValueError) as exc:
            # 请求体里的字段类型/取值不对，同样是客户端问题，不该报 500
            log(f"请求字段有误 {self.path}: {exc}")
            self._json({"error": str(exc)}, 400)
        except Exception as exc:  # noqa: BLE001
            log(f"请求失败 {self.path}: {exc}")
            self._json({"error": str(exc)}, 500)

    def _asr_accept(self, body: dict[str, Any]) -> None:
        if asr_recognizer is None:
            self._json({"error": "ASR 引擎未就绪"}, 503)
            return
        sid = str(body.get("sid") or f"port-{self.client_address[1]}")
        session = get_session(sid)
        samples = pcm_from_base64(body.get("pcm", ""))
        text: list[dict[str, Any]] = []
        with session["lock"]:
            stream = session["stream"]
            if samples.size:
                # 时间轴以前端为准（它会扣除暂停的时间，并且流被回收重建后依然连续）；
                # 没带的话就用引擎自己数的秒数
                chunk_start = session["t"]
                if isinstance(body.get("t"), (int, float)) and body["t"] >= 0:
                    chunk_start = float(body["t"])
                if session["fresh"]:
                    # 新流的第一个音频片：这一句最早也只能从这里开始
                    session["seg_t"] = chunk_start
                    session["fresh"] = False
                stream.accept_waveform(SAMPLE_RATE, samples.tolist())
                session["t"] = chunk_start + samples.size / SAMPLE_RATE
                # 找这句话的开头（点时间戳要跳回句首）：
                # 优先用能量上「出声」的那一片；能量看不出来（电平低/门限没触发）就用
                # 「引擎第一次吐出字的那一片」往回退 0.9 秒，再不济就是这一句流的起点
                rms = float(np.sqrt(np.mean((samples * 32768.0) ** 2))) if samples.size else 0.0
                rms = float(np.sqrt(np.mean((samples * 32768.0) ** 2))) if samples.size else 0.0
                update_noise_floor(session, rms)
                if session["start"] is None and rms > max(session["noise"] * 2.5, 120.0):
                    session["start"] = chunk_start
                session["chunks"].append(samples)
            while asr_recognizer.is_ready(stream):
                asr_recognizer.decode_stream(stream)

            partial = result_text(asr_recognizer, stream)
            if session["start"] is None and partial:
                session["start"] = max(session["seg_t"], session["t"] - 0.9)
            if asr_recognizer.is_endpoint(stream):
                if partial:
                    text.append(finish_segment(session, partial))
                asr_recognizer.reset(stream)
                session["fresh"] = True
                partial = ""
        self._json({
            "text": text,
            "partial": partial,
            "start": None if session["start"] is None else round(session["start"], 2),
        })

    def _asr_flush(self, body: dict[str, Any]) -> None:
        """把还含在嘴里的半句立刻定稿。用户按「暂停/结束」时用，否则最后那句话要等 1.5 秒静音才会出。"""
        if asr_recognizer is None:
            self._json({"error": "ASR 引擎未就绪"}, 503)
            return
        sid = str(body.get("sid") or f"port-{self.client_address[1]}")
        session = get_session(sid)
        text: list[dict[str, Any]] = []
        with session["lock"]:
            stream = session["stream"]
            stream.input_finished()
            while asr_recognizer.is_ready(stream):
                asr_recognizer.decode_stream(stream)
            final = result_text(asr_recognizer, stream)
            if final:
                text.append(finish_segment(session, final))
            # 收尾后的流不能再喂音频，换一条新流接着用；时间轴（t）不变
            session["stream"] = asr_recognizer.create_stream()
            session["fresh"] = True
        self._json({"text": text})

    def _asr_reset(self, body: dict[str, Any] | None = None) -> None:
        sid = str((body or {}).get("sid") or f"port-{self.client_address[1]}")
        with session_lock:
            asr_sessions.pop(sid, None)
        self._json({"ok": True})

    def _speaker_enroll(self, body: dict[str, Any]) -> None:
        name = body.get("name", "")
        if name not in ("spk-1", "spk-2", "spk-3"):
            self._json({"error": "说话人名称必须为 spk-1 / spk-2 / spk-3"}, 400)
            return
        embedding = embedding_from_base64(body.get("pcm", ""))
        if embedding is None:
            self._json({"error": "校准音频过短或说话人引擎未就绪"}, 422)
            return
        with state_lock:
            speakers[name] = embedding
        self._json({"ok": True, "name": name})

    def _speaker_identify(self, body: dict[str, Any]) -> None:
        embedding = embedding_from_base64(body.get("pcm", ""))
        self._json({"speaker": identify_speaker(embedding) if embedding else "unknown"})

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

    def _shutdown(self) -> None:
        instance = self.headers.get("X-Ziliaoku-Instance", "")
        if instance != INSTANCE:
            self._json({"error": "实例号不匹配"}, 403)
            return
        self._json({"ok": True})
        log("收到主程序的退出指令")
        threading.Thread(target=SERVER.shutdown, daemon=True).start()


SERVER: ThreadingHTTPServer  # type: ignore[valid-type]


def main() -> None:
    global SERVER
    start_owner_watchdog()
    init_engines()

    class SingleInstanceServer(ThreadingHTTPServer):
        allow_reuse_address = False
        daemon_threads = True

    try:
        # SO_REUSEADDR 关掉以后，Windows 上 bind 会真的检查端口占用，已有实例在跑就直接失败
        SERVER = SingleInstanceServer(("127.0.0.1", PORT), Handler)
    except OSError as exc:
        log(f"端口 {PORT} 已被占用，已有实例在运行：{exc}")
        return
    log(f"本地语音引擎已启动：http://127.0.0.1:{PORT} build={BUILD_TAG or 'dev'} instance={INSTANCE}")
    try:
        SERVER.serve_forever()
    finally:
        SERVER.server_close()


if __name__ == "__main__":
    main()
