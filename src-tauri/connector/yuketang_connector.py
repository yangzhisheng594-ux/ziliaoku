import contextlib
import io
import json
import os
import re
import socket
import sys
import threading
import traceback
import urllib.parse
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import changjiang_yuketang_cli as ykt


state: Dict[str, Any] = {"thread": None, "error": "", "login": "checking", "name": ""}
state_lock = threading.Lock()
# 允许调用本机连接器的页面来源（资料哭自己的 WebView）
ALLOWED_ORIGINS = (
    "http://localhost:5173",
    "http://localhost:1420",
    "http://tauri.localhost",
    "https://tauri.localhost",
)
course_lock = threading.Lock()
course_cache: Dict[str, Any] = {"expires_at": 0.0, "courses": []}
recommendation_lock = threading.Lock()
recommendation_cache: Dict[str, Any] = {"expires_at": 0.0, "courses": [], "trees": {}}
recommendation_cache["errors"] = []
# 缓存代号：清缓存只加一位数字，不再等正在跑的抓取释放锁。
# 以前 /login、/logout 里的 clear_course_caches() 会阻塞在 recommendation_lock 上，
# 登录失效时点重登就卡住（A06）。
epoch_lock = threading.Lock()
cache_epoch = 0


def bump_cache_epoch() -> int:
    global cache_epoch
    with epoch_lock:
        cache_epoch += 1
        return cache_epoch


def current_cache_epoch() -> int:
    with epoch_lock:
        return cache_epoch
RECENT_COURSE_DAYS = 210

# 主程序启动连接器时通过环境变量告知自己的进程号：主程序没了，连接器必须自己退出。
# 否则主程序被强制结束/崩溃后它会变成孤儿进程一直占着端口，新版本连接器因端口冲突起不来。
OWNER_PID = int(os.environ.get("ZILIAOKU_PARENT_PID", "0") or 0)
INSTANCE = os.environ.get("ZILIAOKU_INSTANCE", "") or f"py-{os.getpid()}-{int(time.time())}"


def start_owner_watchdog() -> None:
    """盯着主程序：主程序一退出，连接器立刻自己收摊。"""
    if os.name != "nt":
        parent = os.getppid()

        def watch_posix() -> None:
            while True:
                time.sleep(2)
                if os.getppid() != parent:
                    print("[connector] 主程序已退出，连接器随之退出", file=sys.stderr, flush=True)
                    os._exit(0)

        threading.Thread(target=watch_posix, daemon=True).start()
        return

    pid = OWNER_PID or os.getppid()
    if pid <= 0:
        return

    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.windll.kernel32
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    # SYNCHRONIZE：只为了等它结束
    handle = kernel32.OpenProcess(0x00100000, False, pid)
    if not handle:
        print(f"[connector] 主程序（pid {pid}）已经不在，连接器不启动", file=sys.stderr, flush=True)
        os._exit(0)

    def watch_windows() -> None:
        kernel32.WaitForSingleObject(wintypes.HANDLE(handle), 0xFFFFFFFF)
        print("[connector] 主程序已退出，连接器随之退出", file=sys.stderr, flush=True)
        os._exit(0)

    threading.Thread(target=watch_windows, daemon=True).start()


def owner_info() -> Dict[str, Any]:
    """随状态接口一起返回：主程序据此分辨「还在用的引擎」和「上次没退干净的残留」。"""
    return {"instance": INSTANCE, "pid": os.getpid(), "owner": OWNER_PID}
DATE_KEYS = {
    "start_time", "end_time", "start_at", "end_at", "start_date", "end_date",
    "course_start_time", "course_end_time", "classroom_start_time", "classroom_end_time",
    "last_activity_time", "last_access_time", "lesson_start_time", "updated_at", "update_time",
    "starttime", "endtime", "startdate", "enddate", "lastactivitytime", "lastaccesstime",
    "lessonstarttime", "updatedat", "updatetime",
}


def courseware_plan(lessons):
    """Compare ordered page identities; names alone never prove duplication."""
    def inspect(entry):
        lesson, pid = entry
        client = ykt.YktClient()
        context = {key: lesson.classroom.get(key) for key in ("classroom_id", "university_id", "platform_id")}
        try:
            slides = ykt.get_ppt_slides(client, lesson.lesson_id, pid, context)
            pages = tuple(str(slide["cover"]) for slide in slides)
        except Exception:
            pages = ()
        return {"lesson_id": lesson.lesson_id, "presentation_id": pid, "page_count": len(pages), "_pages": pages}

    entries = [(lesson, pid) for lesson in lessons for pid in lesson.presentation_ids]
    with ThreadPoolExecutor(max_workers=2) as pool:
        rows = list(pool.map(inspect, entries))
    return classify_courseware(rows)


def classify_courseware(rows):
    for i, row in enumerate(rows):
        pages = row.get("_pages", ())
        candidates = []
        for j, other in enumerate(rows):
            bigger = other.get("_pages", ())
            if i == j or not pages or len(bigger) < len(pages):
                continue
            identical = pages == bigger
            # Preserve order and repeated slides when checking containment.
            cursor = iter(bigger)
            contained = len(pages) >= 2 and all(any(page == item for item in cursor) for page in pages)
            if (identical and j < i) or (len(bigger) > len(pages) and contained):
                candidates.append((len(bigger), -j, other))
        if candidates:
            other = max(candidates, key=lambda item: item[:2])[2]
            row["duplicate_of"] = f'{other["lesson_id"]}:{other["presentation_id"]}'
            row["reason"] = "页图完全相同" if len(pages) == other["page_count"] else f'本版本 {len(pages)} 页已全部包含在 {other["page_count"]} 页版本中'
    return [{key: value for key, value in row.items() if key != "_pages"} for row in rows]


def _parse_date(value: Any) -> Optional[datetime]:
    if isinstance(value, (int, float)):
        timestamp = float(value)
        if timestamp > 10_000_000_000:
            timestamp /= 1000
        if timestamp < 1_000_000_000:
            return None
        try:
            return datetime.fromtimestamp(timestamp)
        except (OSError, OverflowError, ValueError):
            return None
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if re.fullmatch(r"\d{10,13}", text):
        return _parse_date(int(text))
    normalized = text.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
        return parsed.astimezone().replace(tzinfo=None) if parsed.tzinfo else parsed
    except ValueError:
        pass
    match = re.search(r"(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})", text)
    if match:
        try:
            return datetime(int(match.group(1)), int(match.group(2)), int(match.group(3)))
        except ValueError:
            return None
    return None


def _safe_timestamp(value: datetime) -> float:
    """Windows raises OSError [Errno 22] for dates before 1970 (e.g. 1970-01-01 placeholders)."""
    if value == datetime.min:
        return 0.0
    try:
        seconds = value.timestamp()
    except (OSError, OverflowError, ValueError):
        return 0.0
    return seconds if seconds > 0 else 0.0


def _dates_in(value: Any) -> list[datetime]:
    dates: list[datetime] = []
    if isinstance(value, dict):
        for key, child in value.items():
            if key.lower() in DATE_KEYS:
                parsed = _parse_date(child)
                if parsed:
                    dates.append(parsed)
            dates.extend(_dates_in(child))
    elif isinstance(value, list):
        for child in value:
            dates.extend(_dates_in(child))
    return dates


def _is_recent_course(classroom: Dict[str, Any], tree: Dict[str, Any], now: Optional[datetime] = None) -> bool:
    current = now or datetime.now()
    dates = _dates_in(classroom) + _dates_in(tree)
    if dates:
        return max(dates) >= current - timedelta(days=RECENT_COURSE_DAYS)
    term_text = " ".join(str(classroom.get(key) or "") for key in ("classroom_name", "course_name", "semester", "semester_name", "term", "term_name"))
    years = [int(year) for year in re.findall(r"20\d{2}", term_text)]
    return not years or max(years) >= current.year


def _has_courseware(tree: Dict[str, Any]) -> bool:
    for leaf in ykt.iter_leaf_nodes(tree):
        if int(leaf.get("leaf_type") or -1) != 8:
            continue
        title = str(leaf.get("name") or leaf.get("title") or "")
        if not ykt.is_checkin_lesson_name(title):
            return True
    return False


def _courseware_count(tree: Dict[str, Any]) -> int:
    return sum(
        1 for leaf in ykt.iter_leaf_nodes(tree)
        if int(leaf.get("leaf_type") or -1) == 8
        and not ykt.is_checkin_lesson_name(str(leaf.get("name") or leaf.get("title") or ""))
    )


def _course_priority(classroom: Dict[str, Any], tree: Dict[str, Any]) -> Tuple[int, float, str]:
    title = " ".join(str(classroom.get(key) or "") for key in ("course_name", "classroom_name", "course_type_name", "subject_name"))
    score = 0
    if re.search(r"(主修|专业必修|专业核心|培养方案)", title):
        score += 3
    elif re.search(r"(必修|核心课)", title):
        score += 2
    if classroom.get("is_major") in (True, 1, "1", "true", "True"):
        score += 3
    if classroom.get("is_required") in (True, 1, "1", "true", "True") or classroom.get("is_compulsory") in (True, 1, "1", "true", "True"):
        score += 1
    latest = max(_dates_in(classroom) + _dates_in(tree), default=datetime.min)
    return score, _safe_timestamp(latest), title


def _semester_rank(classroom: Dict[str, Any], tree: Dict[str, Any]) -> Tuple[int, int, int]:
    text = " ".join(str(classroom.get(key) or "") for key in ("semester_name", "semester", "term_name", "term", "classroom_name", "course_name"))
    years = [int(year) for year in re.findall(r"20\d{2}", text)]
    if years:
        spring = bool(re.search(r"春|第二学期|第2学期", text))
        autumn = bool(re.search(r"秋|第一学期|第1学期", text))
        year = max(years) if len(years) > 1 and spring else min(years)
        return year, 1 if spring else 2 if autumn else 0, 0
    dates = _dates_in(tree)
    if dates:
        latest = max(dates)
        return latest.year, 2 if latest.month >= 8 else 1, 0
    return 0, 0, 0


def _semester_label(classroom: Dict[str, Any], tree: Dict[str, Any]) -> str:
    year, half, _ = _semester_rank(classroom, tree)
    if year and half:
        return f"{year} 年{'秋季' if half == 2 else '春季'}学期"
    if year:
        return f"{year} 年（学期未注明）"
    return "未注明学期"


def clear_course_caches() -> None:
    # 只抬代号 + 就地清空，不抢任何一把锁：登录/登出线程永远不会被慢抓取堵住（A06）
    bump_cache_epoch()
    recommendation_cache.update({"expires_at": 0.0, "courses": [], "trees": {}, "errors": []})
    course_cache.update({"expires_at": 0.0, "courses": []})


def mark_logged_out(message: str = "雨课堂登录已失效，请重新扫码登录") -> None:
    clear_course_caches()
    with state_lock:
        state.update({"error": message, "login": "disconnected", "name": ""})


def get_current_student_courses(refresh: bool = False) -> Any:
    with course_lock:
        if not refresh and course_cache["expires_at"] > time.monotonic():
            return course_cache["courses"]
    epoch = current_cache_epoch()
    # 网络请求放在锁外面：登录失效重登时清缓存不会被一次慢请求拖住（A06）
    client = ykt.YktClient()
    client.check_status()
    courses = [item for item in ykt.discover_classrooms(client, student_only=True, include_archived=True) if item.get("classroom_id")]
    with course_lock:
        if epoch == current_cache_epoch():
            course_cache["courses"] = courses
            course_cache["expires_at"] = time.monotonic() + 45
    return courses


def get_recommended_student_courses(refresh: bool = False) -> tuple[list[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    with recommendation_lock:
        if not refresh and recommendation_cache["expires_at"] > time.monotonic():
            return recommendation_cache["courses"], recommendation_cache["trees"]
    epoch = current_cache_epoch()
    # 计算阶段不持锁：一次慢抓取不该把登录/登出时的清缓存挡住（A06）
    classrooms = get_current_student_courses(refresh=refresh)
    def inspect(classroom: Dict[str, Any]) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]], str]:
        client = ykt.YktClient()
        client.auto_save = False
        tree = ykt.get_course_tree(client, classroom)
        if tree and _has_courseware(tree):
            tree["_resolved_lessons"] = ykt.discover_lessons(client, [classroom], course_trees={str(classroom["classroom_id"]): tree})
        return classroom, tree, ""

    available: list[tuple[Dict[str, Any], Dict[str, Any]]] = []
    errors: list[Dict[str, str]] = []
    if classrooms:
        with ThreadPoolExecutor(max_workers=min(6, len(classrooms))) as pool:
            results = iter(pool.map(inspect, classrooms))
            for classroom in classrooms:
                try:
                    scanned_classroom, tree, _ = next(results)
                except Exception as exc:
                    # 附带最后一段堆栈，避免只显示裸 "[Errno 22] Invalid argument" 无法定位
                    error = str(exc)
                    detail = "".join(traceback.format_exception_only(type(exc), exc)).strip()
                    tb = traceback.format_exc().strip().splitlines()
                    frames = [line.strip() for line in tb if 'File "' in line][-2:]
                    if frames:
                        detail += " @ " + " | ".join(frames)
                    errors.append({"course": classroom.get("course_name") or classroom.get("classroom_name") or str(classroom.get("classroom_id")), "error": detail or error})
                    if "HTTP 429" in error or "HTTP 403" in error:
                        errors.append({"course": "", "error": "雨课堂暂时限制了请求，请停止刷新并稍后再试。"})
                        break
                    continue
                classroom = scanned_classroom
                if tree and _has_courseware(tree):
                    tree.setdefault("_resolved_lessons", [])
                    available.append((classroom, tree))
    def sort_key(item: Tuple[Dict[str, Any], Dict[str, Any]]) -> Tuple[int, int, int, int, float, str]:
        try:
            semester = _semester_rank(item[0], item[1])
            score, latest, title = _course_priority(item[0], item[1])
        except Exception:
            title = str(item[0].get("course_name") or item[0].get("classroom_name") or "")
            return 0, 0, 0, 0, 0.0, title
        return -semester[0], -semester[1], -semester[2], -score, -latest, title

    available.sort(key=sort_key)
    if any("UNAUTHENTICATED" in item.get("error", "") or "not logged in" in item.get("error", "").lower() for item in errors):
        mark_logged_out()
        raise ykt.ApiError("not logged in: UNAUTHENTICATED")
    courses = []
    trees: Dict[str, Dict[str, Any]] = {}
    for classroom, tree in available:
        filtered = {**classroom, "semester_label": _semester_label(classroom, tree), "presentation_count": sum(len(lesson.presentation_ids) for lesson in tree["_resolved_lessons"]), "courseware_count": _courseware_count(tree), "resolution_pending": not bool(tree["_resolved_lessons"])}
        courses.append(filtered)
        trees[str(classroom.get("classroom_id"))] = tree
    with recommendation_lock:
        # 抓取期间有人清了缓存（重新登录/登出）就别把旧结果写回去
        if epoch == current_cache_epoch():
            recommendation_cache["courses"] = courses
            recommendation_cache["trees"] = trees
            recommendation_cache["errors"] = errors
            recommendation_cache["expires_at"] = time.monotonic() + 300
    return courses, trees


class Handler(BaseHTTPRequestHandler):
    server_version = "ZiliaokuConnector/1.0"
    def log_message(self, format: str, *args: Any) -> None:
        return

    def _cors(self) -> None:
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Expose-Headers", "Content-Disposition")

    def _json(self, payload: Dict[str, Any], status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _file(self, path: Path, content_type: str, name: str = "") -> None:
        raw = path.read_bytes()
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        if name:
            quoted = urllib.parse.quote(name)
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quoted)
        self.end_headers()
        self.wfile.write(raw)

    def _forbidden_if_cross_site(self) -> bool:
        """只接受资料哭自身页面发起的写操作。

        浏览器允许任何网页向 127.0.0.1 发明文 POST；没有这道检查，
        随便一个恶意页面都能调 /logout 把人踢下线（A07）。
        """
        origin = self.headers.get("Origin", "")
        if origin and origin not in ALLOWED_ORIGINS:
            self._json({"error": "只允许资料哭应用自身调用本机连接器"}, 403)
            return True
        # 不再看 Sec-Fetch-Site：资料哭页面源是 tauri.localhost，连接器在 127.0.0.1，
        # 正常请求天然就是 cross-site，这道检查会把扫码登录也拦成 403。
        # Origin 白名单已经能挡住恶意网页（浏览器跨域 POST 必带 Origin）。
        return False

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        try:
            if parsed.path == "/status":
                with state_lock:
                    thread = state["thread"]
                    error = state["error"]
                    login = state["login"]
                    name = state["name"]
                if thread is not None and thread.is_alive():
                    qr = ykt.CACHE_DIR / "wechat-login-qrcode.jpg"
                    self._json({**owner_info(), "state": "waiting_scan" if qr.exists() else "connecting", "qr": qr.exists()})
                    return
                if error:
                    self._json({**owner_info(), "state": "error", "message": error})
                    return
                self._json({**owner_info(), "state": login, "name": name})
                return
            if parsed.path == "/qr":
                qr = ykt.CACHE_DIR / "wechat-login-qrcode.jpg"
                if not qr.exists():
                    self._json({"error": "二维码还没有生成"}, 404)
                    return
                self._file(qr, "image/jpeg")
                return
            if parsed.path == "/courses":
                try:
                    courses, _ = get_recommended_student_courses(refresh=params.get("refresh", [""])[0] == "1")
                except ykt.ApiError as exc:
                    if "UNAUTHENTICATED" in str(exc) or "not logged in" in str(exc).lower() or "HTTP 401" in str(exc):
                        mark_logged_out()
                        self._json({"error": "雨课堂登录已失效，请重新扫码登录", "state": "disconnected"}, 401)
                        return
                    raise
                self._json({"courses": courses, "errors": recommendation_cache.get("errors", []), "filter": "在学和归档课堂中包含 PPT 资源的课程"})
                return
            if parsed.path in ("/lessons", "/plan"):
                classroom_id = params.get("classroom_id", [""])[0]
                if not classroom_id:
                    self._json({"error": "缺少课堂编号"}, 400)
                    return
                client = ykt.YktClient()
                try:
                    client.check_status()
                except ykt.ApiError as exc:
                    if "UNAUTHENTICATED" in str(exc) or "not logged in" in str(exc).lower() or "HTTP 401" in str(exc):
                        mark_logged_out()
                        self._json({"error": "雨课堂登录已失效，请重新扫码登录", "state": "disconnected"}, 401)
                        return
                    raise
                available, trees = get_recommended_student_courses()
                classrooms = [item for item in available if item.get("classroom_id") == classroom_id]
                if not classrooms:
                    self._json({"error": "这门课已不在近期课件筛选结果中，请刷新课程列表"}, 404)
                    return
                lessons = trees[classroom_id]["_resolved_lessons"]
                if parsed.path == "/plan":
                    self._json({"items": courseware_plan(lessons)})
                    return
                self._json({"lessons": [{"lesson_id": item.lesson_id, "lesson_name": item.lesson_name, "presentation_ids": item.presentation_ids, "classroom": item.classroom} for item in lessons], "unresolved_count": max(0, _courseware_count(trees[classroom_id]) - len(lessons))})
                return
            self._json({"error": "未知接口"}, 404)
        except Exception as exc:
            self._json({"error": str(exc)}, 502)

    def do_POST(self) -> None:
        if self._forbidden_if_cross_site():
            return
        parsed = urllib.parse.urlparse(self.path)
        try:
            if parsed.path == "/login":
                force = (urllib.parse.parse_qs(parsed.query).get("force") or ["0"])[0] == "1"
                with state_lock:
                    thread = state["thread"]
                    if thread is not None and thread.is_alive() and not force:
                        # 还在等扫码：把当前状态告诉前端，让它继续轮询二维码。
                        self._json({"state": state.get("login", "connecting"), "running": True}, 202)
                        return
                    state["error"] = ""
                    state["login"] = "connecting"
                    state["name"] = ""
                    # 抢答序号：force 重开时旧线程还在跑，它回来的结果必须被丢掉，
                    # 否则会把新二维码的状态覆盖成上一轮的 error。
                    state["login_epoch"] = state.get("login_epoch", 0) + 1
                    epoch = state["login_epoch"]
                clear_course_caches()
                qr = ykt.CACHE_DIR / "wechat-login-qrcode.jpg"
                qr.unlink(missing_ok=True)

                def run_login() -> None:
                    try:
                        # 雨课堂服务端二维码约 4 分钟就作废（19:57 登录成功、20:01 提示过期），
                        # 等 300 秒只会等到一个已经废掉的码，改成 240 秒贴着服务端走。
                        args = type("Args", (), {"timeout": 240, "open_qr": False})()
                        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                            ykt.login_with_wechat(args)
                        profile = ykt.YktClient().check_status()
                        clear_course_caches()
                        with state_lock:
                            if state.get("login_epoch") != epoch:
                                return
                            state["login"] = "connected"
                            state["name"] = str(profile.get("name", ""))
                    except Exception as exc:
                        with state_lock:
                            if state.get("login_epoch") != epoch:
                                return
                            state["error"] = str(exc)
                            state["login"] = "error"

                worker = threading.Thread(target=run_login, daemon=True)
                with state_lock:
                    state["thread"] = worker
                worker.start()
                self._json({"state": "connecting"}, 202)
                return
            if parsed.path == "/logout":
                with state_lock:
                    thread = state["thread"]
                    if thread is not None and thread.is_alive():
                        self._json({"error": "正在等待扫码，请稍候"}, 409)
                        return
                    state.update({"error": "", "login": "disconnected", "name": ""})
                clear_course_caches()
                for path in (ykt.COOKIE_FILE, ykt.SESSION_FILE, ykt.CACHE_DIR / "wechat-login-qrcode.jpg"):
                    try: path.unlink(missing_ok=True)
                    except OSError: pass
                self._json({"state": "disconnected"})
                return
            if parsed.path == "/download":
                size = int(self.headers.get("Content-Length", "0"))
                request = json.loads(self.rfile.read(size) or b"{}")
                classroom_id = str(request.get("classroom_id", ""))
                lesson_id = str(request.get("lesson_id", ""))
                presentation_id = str(request.get("presentation_id", ""))
                if not classroom_id or not lesson_id or not presentation_id:
                    self._json({"error": "请选择一个课件"}, 400)
                    return
                client = ykt.YktClient()
                client.check_status()
                available, trees = get_recommended_student_courses()
                classrooms = [item for item in available if item.get("classroom_id") == classroom_id]
                if not classrooms:
                    self._json({"error": "这门课已不在近期课件筛选结果中，请刷新课程列表"}, 404)
                    return
                lessons = trees[classroom_id]["_resolved_lessons"]
                lesson = next((item for item in lessons if item.lesson_id == lesson_id and presentation_id in item.presentation_ids), None)
                if lesson is None:
                    self._json({"error": "这个课件当前不可访问"}, 404)
                    return
                from dataclasses import replace
                lesson = replace(lesson, presentation_ids=[presentation_id])
                # Isolate presentations even when a lesson has only one selected ID.
                output_dir = ykt.CACHE_DIR / "selected-courseware" / classroom_id / lesson_id / presentation_id
                paths = ykt.download_lesson(client, lesson, output_dir, force=True)
                if not paths:
                    self._json({"error": "雨课堂没有返回可下载的课件页"}, 502)
                    return
                safe_course = re.sub(r"[\\/:*?\"<>|]", "_", str(classrooms[0].get("course_name") or classrooms[0].get("classroom_name") or "课程"))
                safe_lesson = re.sub(r"[\\/:*?\"<>|]", "_", lesson.lesson_name)
                download_name = f"{safe_course}_{safe_lesson}_{presentation_id}.pdf"
                self._file(paths[0], "application/pdf", download_name)
                return
            self._json({"error": "未知接口"}, 404)
        except Exception as exc:
            self._json({"error": str(exc)}, 502)


def main() -> None:
    start_owner_watchdog()
    data_dir = Path(os.environ.get("APPDATA", str(Path.home()))) / "资料哭" / "雨课堂"
    data_dir.mkdir(parents=True, exist_ok=True)
    ykt.SCRIPT_DIR = data_dir
    ykt.DEFAULT_OUTPUT_DIR = data_dir / "课件下载"
    ykt.COOKIE_FILE = data_dir / ".ykt-cookies.txt"
    ykt.SESSION_FILE = data_dir / ".ykt-session.json"
    ykt.CACHE_DIR = data_dir / ".cache"
    ykt.CACHE_DIR.mkdir(parents=True, exist_ok=True)

    def check_saved_login() -> None:
        try:
            profile = ykt.YktClient().check_status()
            with state_lock:
                state["login"] = "connected"
                state["name"] = str(profile.get("name", ""))
        except Exception:
            with state_lock:
                if state["login"] == "checking":
                    state["login"] = "disconnected"

    # 单实例保护：关闭 SO_REUSEADDR 后，若已有连接器监听 39742，bind 会直接失败。
    # 历史上多个 sidecar 并存时请求被随机分发到不同实例，状态不一致导致
    # "[Errno 22] Invalid argument" 等随机错误，这里从源头阻止第二实例启动。
    class SingleInstanceServer(ThreadingHTTPServer):
        allow_reuse_address = False
        daemon_threads = True

    try:
        server = SingleInstanceServer(("127.0.0.1", 39742), Handler)
    except OSError as exc:
        print(f"[connector] 端口 39742 已被占用，已有实例在运行，本实例退出：{exc}", file=sys.stderr)
        return

    threading.Thread(target=check_saved_login, daemon=True).start()
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
