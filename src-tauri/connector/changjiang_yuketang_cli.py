#!/usr/bin/env python3
from __future__ import annotations

import argparse
import base64
import http.cookiejar
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple


HOST = "changjiang.yuketang.cn"
BASE_URL = f"https://{HOST}"
# PyInstaller onefile 解包后 __file__ 在 %TEMP%\_MEIxxxx，cookie 和二维码全写进临时目录，
# 进程一退就没了 —— 表现就是每次打开电脑版都得重新扫码。冻结时以 exe 所在目录为准。
if getattr(sys, "frozen", False):
    SCRIPT_DIR = Path(sys.executable).resolve().parent
else:
    SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_OUTPUT_DIR = SCRIPT_DIR / "课件下载"
COOKIE_FILE = SCRIPT_DIR / ".ykt-cookies.txt"
SESSION_FILE = SCRIPT_DIR / ".ykt-session.json"
CACHE_DIR = SCRIPT_DIR / ".cache"

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15"
)


def eprint(*args: Any) -> None:
    print(*args, file=sys.stderr)


def sanitize_filename(name: str, fallback: str = "未命名") -> str:
    name = (name or fallback).strip()
    name = re.sub(r"[\x00-\x1f/\\:*?\"<>|]+", "_", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return (name or fallback)[:150]


def make_cookie(name: str, value: str, domain: str = HOST) -> http.cookiejar.Cookie:
    return http.cookiejar.Cookie(
        version=0,
        name=name,
        value=value,
        port=None,
        port_specified=False,
        domain=domain,
        domain_specified=True,
        domain_initial_dot=False,
        path="/",
        path_specified=True,
        secure=False,
        expires=None,
        discard=True,
        comment=None,
        comment_url=None,
        rest={},
        rfc2109=False,
    )


def parse_cookie_string(cookie_string: str) -> Dict[str, str]:
    cookie_string = cookie_string.strip()
    if cookie_string.lower().startswith("cookie:"):
        cookie_string = cookie_string.split(":", 1)[1].strip()
    result: Dict[str, str] = {}
    for part in cookie_string.split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        name = name.strip()
        value = value.strip()
        if name:
            result[name] = value
    return result


class ApiError(RuntimeError):
    pass


class YktClient:
    def __init__(self, cookie_file: Optional[Path] = None):
        self.cookie_file = cookie_file or COOKIE_FILE
        self.auto_save = True
        self.cookie_jar = http.cookiejar.MozillaCookieJar(str(self.cookie_file))
        if self.cookie_file.exists():
            self.cookie_jar.load(ignore_discard=True, ignore_expires=True)
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cookie_jar)
        )

    def save(self) -> None:
        self.cookie_file.parent.mkdir(parents=True, exist_ok=True)
        self.cookie_jar.save(ignore_discard=True, ignore_expires=True)

    def import_cookie(self, cookie_string: str, save: bool = True) -> None:
        for name, value in parse_cookie_string(cookie_string).items():
            self.cookie_jar.set_cookie(make_cookie(name, value))
        self.auto_save = save
        if save:
            self.save()

    def set_context(self, classroom_id: Optional[Any] = None, university_id: Optional[Any] = None, platform_id: Optional[Any] = None) -> None:
        values = {
            "xtbz": "ykt",
            "django_language": "zh-cn",
        }
        if classroom_id:
            values["classroomId"] = str(classroom_id)
            values["classroom_id"] = str(classroom_id)
        if university_id:
            values["uv_id"] = str(university_id)
            values["university_id"] = str(university_id)
        if platform_id:
            values["platform_id"] = str(platform_id)
        for name, value in values.items():
            self.cookie_jar.set_cookie(make_cookie(name, value))

    def headers(self, context: Optional[Dict[str, Any]] = None, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        context = context or {}
        headers = {
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh-Hans;q=0.9",
            "User-Agent": USER_AGENT,
            "Referer": f"{BASE_URL}/v2/web",
            "xtbz": "ykt",
            "Xt-Agent": "web",
        }
        classroom_id = context.get("classroom_id") or context.get("classroomId")
        university_id = context.get("university_id") or context.get("uv_id")
        platform_id = context.get("platform_id") or context.get("platform")
        if classroom_id:
            headers["classroom-id"] = str(classroom_id)
        if university_id:
            headers["uv-id"] = str(university_id)
            headers["university-id"] = str(university_id)
        if platform_id:
            headers["platform-id"] = str(platform_id)
        if extra:
            headers.update(extra)
        return headers

    def request(
        self,
        path_or_url: str,
        *,
        method: str = "GET",
        params: Optional[Dict[str, Any]] = None,
        body: Optional[bytes] = None,
        json_body: Optional[Dict[str, Any]] = None,
        context: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
        timeout: int = 30,
        expect_json: bool = True,
    ) -> Any:
        if path_or_url.startswith("http://") or path_or_url.startswith("https://"):
            url = path_or_url
        else:
            url = BASE_URL + path_or_url
        if params:
            sep = "&" if "?" in url else "?"
            url += sep + urllib.parse.urlencode(params)
        req_headers = self.headers(context, headers)
        if json_body is not None:
            body = json.dumps(json_body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
        try:
            raw = b""
            for attempt in range(3):
                try:
                    with self.opener.open(req, timeout=timeout) as response:
                        raw = response.read()
                    break
                except urllib.error.HTTPError as exc:
                    detail = exc.read().decode("utf-8", "replace")[:500]
                    if exc.code >= 500 and attempt < 2:
                        time.sleep(0.5 * (attempt + 1))
                        continue
                    raise ApiError(f"{method} {url} failed: HTTP {exc.code} {detail}") from exc
                except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
                    if attempt >= 2:
                        raise ApiError(f"{method} {url} failed after retries: {exc}") from exc
                    time.sleep(0.5 * (attempt + 1))
        finally:
            if self.auto_save:
                try:
                    self.save()
                except Exception:
                    pass
        if not expect_json:
            return raw
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ApiError(f"{method} {url} did not return JSON: {raw[:200]!r}") from exc

    def get_json(self, path: str, params: Optional[Dict[str, Any]] = None, context: Optional[Dict[str, Any]] = None) -> Any:
        return self.request(path, params=params, context=context)

    def post_json_raw_body(self, path: str, payload: Dict[str, Any]) -> Any:
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        last: Optional[BaseException] = None
        for content_type in (
            "application/x-www-form-urlencoded; charset=UTF-8",
            "application/json",
        ):
            try:
                result = self.request(
                    path,
                    method="POST",
                    body=raw,
                    headers={"Content-Type": content_type},
                )
                if isinstance(result, dict) and result.get("success"):
                    return result
                last = ApiError(f"{path} returned {result}")
            except ApiError as exc:
                last = exc
        raise ApiError(f"POST {path} failed: {last}")

    def check_status(self) -> Dict[str, Any]:
        data = self.get_json("/api/v3/user/basic-info")
        if not isinstance(data, dict) or data.get("code") != 0:
            raise ApiError(f"not logged in: {data}")
        return data.get("data") or {}


class WebSocketClient:
    def __init__(self, host: str = HOST, path: str = "/wsapp/"):
        self.host = host
        self.path = path
        self.sock: Optional[ssl.SSLSocket] = None

    def connect(self) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        request = (
            f"GET {self.path} HTTP/1.1\r\n"
            f"Host: {self.host}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Origin: https://{self.host}\r\n"
            f"User-Agent: {USER_AGENT}\r\n"
            "\r\n"
        )
        raw_sock = socket.create_connection((self.host, 443), timeout=20)
        ctx = ssl.create_default_context()
        self.sock = ctx.wrap_socket(raw_sock, server_hostname=self.host)
        self.sock.sendall(request.encode("ascii"))
        response = b""
        while b"\r\n\r\n" not in response:
            chunk = self.sock.recv(4096)
            if not chunk:
                break
            response += chunk
        header = response.decode("iso-8859-1", "replace").split("\r\n\r\n", 1)[0]
        if "101 Switching Protocols" not in header:
            raise ApiError(f"websocket handshake failed: {header}")

    def close(self) -> None:
        if self.sock:
            try:
                self.sock.close()
            finally:
                self.sock = None

    def send_frame(self, opcode: int, payload: bytes) -> None:
        if not self.sock:
            raise ApiError("websocket is not connected")
        first = 0x80 | opcode
        mask = os.urandom(4)
        length = len(payload)
        if length < 126:
            header = struct.pack("!BB", first, 0x80 | length)
        elif length < 65536:
            header = struct.pack("!BBH", first, 0x80 | 126, length)
        else:
            header = struct.pack("!BBQ", first, 0x80 | 127, length)
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        self.sock.sendall(header + mask + masked)

    def send_text(self, text: str) -> None:
        self.send_frame(0x1, text.encode("utf-8"))

    def recv_frame(self) -> Tuple[int, bytes]:
        if not self.sock:
            raise ApiError("websocket is not connected")
        header = self._recv_exact(2)
        first, second = header
        opcode = first & 0x0F
        masked = second & 0x80
        length = second & 0x7F
        if length == 126:
            length = struct.unpack("!H", self._recv_exact(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", self._recv_exact(8))[0]
        mask = self._recv_exact(4) if masked else b""
        payload = self._recv_exact(length)
        if masked:
            payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        return opcode, payload

    def _recv_exact(self, length: int) -> bytes:
        assert self.sock is not None
        data = b""
        while len(data) < length:
            chunk = self.sock.recv(length - len(data))
            if not chunk:
                raise ApiError("websocket closed unexpectedly")
            data += chunk
        return data

    def recv_json(self, timeout: int = 180) -> Dict[str, Any]:
        assert self.sock is not None
        end = time.time() + timeout
        while time.time() < end:
            self.sock.settimeout(max(1, min(10, int(end - time.time()))))
            try:
                opcode, payload = self.recv_frame()
            except socket.timeout:
                continue
            if opcode == 0x8:
                raise ApiError("websocket closed before login completed")
            if opcode == 0x9:
                self.send_frame(0xA, payload)
                continue
            if opcode != 0x1:
                continue
            return json.loads(payload.decode("utf-8"))
        raise ApiError("login timed out")


def open_file(path: Path) -> None:
    opener = "open" if sys.platform == "darwin" else "xdg-open"
    try:
        subprocess.run([opener, str(path)], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass


def _log_login(msg: Any) -> None:
    """登录过程中的 WebSocket 消息落盘。打包成 exe 后没有控制台，
    出问题只能靠这份日志判断到底收到了什么。"""
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        with open(CACHE_DIR / "login-debug.log", "a", encoding="utf-8") as handle:
            handle.write(f"{time.strftime('%H:%M:%S')} {json.dumps(msg, ensure_ascii=False) if not isinstance(msg, str) else msg}\n")
    except Exception:
        pass


def login_with_wechat(args: argparse.Namespace) -> None:
    client = YktClient()
    client.auto_save = False
    client.request("/web?use_old_qr=1", expect_json=False)
    ws = WebSocketClient()
    ws.connect()
    try:
        ws.send_text(json.dumps({"op": "requestlogin", "role": "web", "version": 1.4, "type": "qrcode", "from": "web"}, separators=(",", ":")))
        qr_seen = False
        eprint("正在获取微信登录二维码...")
        while True:
            msg = ws.recv_json(timeout=args.timeout)
            _log_login(msg)
            op = msg.get("op")
            if op == "requestlogin":
                qr_url = msg.get("ticket") or msg.get("qrcode")
                if not qr_url:
                    raise ApiError(f"login qr response missing ticket: {msg}")
                CACHE_DIR.mkdir(parents=True, exist_ok=True)
                qr_path = CACHE_DIR / "wechat-login-qrcode.jpg"
                raw = urllib.request.urlopen(qr_url, timeout=20).read()
                qr_path.write_bytes(raw)
                print(f"请用微信扫描二维码：{qr_path}")
                print(f"二维码链接：{qr_url}")
                if args.open_qr:
                    open_file(qr_path)
                qr_seen = True
                eprint("等待微信确认登录...")
            elif op == "loginsuccess":
                if not qr_seen:
                    eprint("已收到登录确认。")
                payload = {"UserID": msg.get("UserID"), "Auth": msg.get("Auth")}
                if not payload["UserID"] or not payload["Auth"]:
                    raise ApiError(f"login success response missing credentials: {msg}")
                result = client.post_json_raw_body("/pc/web_login", payload)
                if not isinstance(result, dict) or not result.get("success"):
                    raise ApiError(f"/pc/web_login failed: {result}")
                client.auto_save = True
                client.save()
                profile = client.check_status()
                SESSION_FILE.write_text(json.dumps({"host": HOST, "user": profile, "saved_at": int(time.time())}, ensure_ascii=False, indent=2), encoding="utf-8")
                print(f"登录成功：{profile.get('name')} ({profile.get('schoolNumber') or profile.get('id')})")
                print(f"登录态已保存：{COOKIE_FILE}")
                return
            else:
                text = json.dumps(msg, ensure_ascii=False)
                eprint(f"收到登录状态：{text}")
                # 服务端把这张码作废了，别原地等到超时，直接换一张新码继续等
                if "expire" in text.lower() or "过期" in text:
                    ws.send_text(json.dumps({"op": "requestlogin", "role": "web", "version": 1.4, "type": "qrcode", "from": "web"}, separators=(",", ":")))
                    eprint("二维码已过期，已自动重新获取")
    finally:
        ws.close()


def collect_classrooms(value: Any, source: str, result: Dict[str, Dict[str, Any]]) -> None:
    if isinstance(value, list):
        for item in value:
            collect_classrooms(item, source, result)
        return
    if not isinstance(value, dict):
        return

    if isinstance(value.get("classroom"), dict):
        merged = dict(value.get("classroom") or {})
        for key in (
            "teacher", "university_name", "university_logo", "university_mini_logo",
            "start_time", "end_time", "start_at", "end_at", "start_date", "end_date",
            "course_start_time", "course_end_time", "classroom_start_time", "classroom_end_time",
            "last_activity_time", "last_access_time", "updated_at", "update_time",
            "semester", "semester_name", "term", "term_name", "course_type", "course_type_name",
            "subject_name", "is_major", "is_required", "is_compulsory",
        ):
            if key in value and key not in merged:
                merged[key] = value[key]
        collect_classrooms(merged, source, result)

    classroom_id = value.get("classroom_id")
    if classroom_id is None and "course" in value and ("students_count" in value or "is_pro" in value):
        classroom_id = value.get("id")
    if classroom_id is not None:
        course = value.get("course") if isinstance(value.get("course"), dict) else {}
        item = {
            "classroom_id": str(classroom_id),
            "classroom_name": value.get("classroom_name") or value.get("name") or "",
            "course_id": value.get("course_id") or course.get("id"),
            "course_name": value.get("course_name") or course.get("name") or value.get("name") or "",
            "teacher_name": (value.get("teacher") or {}).get("name") if isinstance(value.get("teacher"), dict) else "",
            "university_id": value.get("university_id") or course.get("university_id"),
            "platform_id": course.get("platform") or value.get("platform") or 3,
            "source": source,
        }
        for key in (
            "start_time", "end_time", "start_at", "end_at", "start_date", "end_date",
            "course_start_time", "course_end_time", "classroom_start_time", "classroom_end_time",
            "last_activity_time", "last_access_time", "updated_at", "update_time",
            "semester", "semester_name", "term", "term_name", "course_type", "course_type_name",
            "subject_name", "is_major", "is_required", "is_compulsory",
        ):
            if key in value:
                item[key] = value[key]
            elif key in course:
                item[key] = course[key]
        result.setdefault(item["classroom_id"], item)

    for nested_key in ("data", "classrooms", "courses", "pending_archive_classrooms"):
        if nested_key in value:
            collect_classrooms(value[nested_key], source, result)


def discover_classrooms(client: YktClient, include_archived: bool = False, student_only: bool = False) -> List[Dict[str, Any]]:
    endpoints = [("/v/course_meta/learning_list/", "learning_list")]
    if not student_only:
        endpoints.extend([
            ("/v/course_meta/teaching_list/", "teaching_list"),
            ("/v/course_meta/my_courses", "my_courses"),
            ("/v/course_meta/my_courses_top", "my_courses_top"),
        ])
    if include_archived or student_only:
        endpoints.extend(
            [
                ("/v2/api/web/classroom_archive", "archive"),
                ("/v/course_meta/pending_archive_classrooms", "pending_archive"),
            ]
        )
    result: Dict[str, Dict[str, Any]] = {}
    for path, source in endpoints:
        try:
            data = client.get_json(path)
            collect_classrooms(data, source, result)
        except Exception as exc:
            eprint(f"跳过课程列表接口 {path}: {exc}")
    return sorted(result.values(), key=lambda x: (x.get("course_name") or "", x.get("classroom_name") or "", x.get("classroom_id") or ""))


def iter_leaf_nodes(value: Any) -> Iterable[Dict[str, Any]]:
    if isinstance(value, dict):
        if "leaf_type" in value and "id" in value:
            yield value
        for child in value.values():
            yield from iter_leaf_nodes(child)
    elif isinstance(value, list):
        for item in value:
            yield from iter_leaf_nodes(item)


def get_course_tree(client: YktClient, classroom: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    context = {
        "classroom_id": classroom.get("classroom_id"),
        "university_id": classroom.get("university_id"),
        "platform_id": classroom.get("platform_id"),
    }
    client.set_context(context.get("classroom_id"), context.get("university_id"), context.get("platform_id"))
    data = client.get_json("/mooc-api/v1/lms/learn/course/chapter", {"cid": classroom["classroom_id"]}, context)
    if isinstance(data, dict) and data.get("success"):
        return data.get("data") or {}
    return None


def leaf_to_lesson_id(client: YktClient, leaf: Dict[str, Any], context: Dict[str, Any]) -> Optional[str]:
    leaf_id = leaf.get("id")
    if not leaf_id:
        return None
    try:
        data = client.get_json(
            "/c27/online_courseware/instance/resource_tree/leaf_level_info/",
            {"leaf_level_id": leaf_id, "no_loading": "false"},
            context,
        )
        payload = data.get("data") if isinstance(data, dict) else {}
        lesson_id = payload.get("leaf_type_id")
        if lesson_id:
            return str(lesson_id)
    except Exception as exc:
        eprint(f"  叶子 {leaf_id} 映射 lesson_id 失败：{exc}")
    return None


def get_lesson_info(client: YktClient, lesson_id: str, context: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    for path in (
        "/api/v3/classroom-report/student/lesson-info",
        "/api/v3/classroom-report/lesson-info",
    ):
        try:
            data = client.get_json(path, {"lesson_id": lesson_id}, context)
            if isinstance(data, dict) and data.get("code") == 0 and isinstance(data.get("data"), dict):
                return data["data"]
        except Exception:
            continue
    return None


def get_ppt_slides(client: YktClient, lesson_id: str, presentation_id: str, context: Dict[str, Any]) -> List[Dict[str, Any]]:
    for path in (
        "/api/v3/classroom-report/student/ppt",
        "/api/v3/classroom-report/ppt",
    ):
        try:
            data = client.get_json(path, {"lesson_id": lesson_id, "presentationId": presentation_id}, context)
            if isinstance(data, dict) and data.get("code") == 0:
                slides = (data.get("data") or {}).get("slideList") or []
                if slides:
                    return sorted(
                        [slide for slide in slides if slide.get("cover") and slide.get("visible", True)],
                        key=lambda slide: int(slide.get("index") or 0),
                    )
        except Exception:
            continue
    return []


@dataclass
class LessonRecord:
    classroom: Dict[str, Any]
    lesson_id: str
    lesson_name: str
    activity_id: Optional[Any]
    presentation_ids: List[str]


def parse_lesson_report_url(url: str) -> Optional[Tuple[str, str, str]]:
    match = re.search(r"/student-lesson-report/(\d+)/(\d+)/(\d+)", url)
    if not match:
        return None
    return match.group(1), match.group(2), match.group(3)


def is_checkin_lesson_name(name: str) -> bool:
    return bool(re.search(r"(考勤|签到|签退|点名|到课|出勤)", name or ""))


def discover_lessons(
    client: YktClient,
    classrooms: List[Dict[str, Any]],
    limit: Optional[int] = None,
    include_checkin: bool = False,
    course_trees: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[LessonRecord]:
    lessons: List[LessonRecord] = []
    seen_lessons = set()
    for idx, classroom in enumerate(classrooms, start=1):
        if limit and idx > limit:
            break
        title = f"{classroom.get('course_name') or '未知课程'} / {classroom.get('classroom_name') or classroom['classroom_id']}"
        eprint(f"[{idx}/{len(classrooms)}] 扫描课程：{title}")
        context = {
            "classroom_id": classroom.get("classroom_id"),
            "university_id": classroom.get("university_id"),
            "platform_id": classroom.get("platform_id"),
        }
        tree = (course_trees or {}).get(str(classroom.get("classroom_id")))
        if tree is None:
            try:
                tree = get_course_tree(client, classroom)
            except Exception as exc:
                eprint(f"  跳过，课程学习树读取失败：{exc}")
                continue
        if not tree:
            continue
        ppt_leaves = [leaf for leaf in iter_leaf_nodes(tree) if int(leaf.get("leaf_type") or -1) == 8]

        def resolve_lesson(leaf: Dict[str, Any]) -> Tuple[Dict[str, Any], Optional[str]]:
            return leaf, leaf_to_lesson_id(client, leaf, context)

        # Course-tree reads are independent. Use a small pool and avoid concurrent cookie-file writes.
        client.auto_save = False
        try:
            with ThreadPoolExecutor(max_workers=min(2, len(ppt_leaves)) or 1) as pool:
                resolved_leaves = pool.map(resolve_lesson, ppt_leaves)
                unique_lessons = [
                    (leaf, lesson_id)
                    for leaf, lesson_id in resolved_leaves
                    if lesson_id and (str(classroom.get("classroom_id")), lesson_id) not in seen_lessons
                ]
                seen_lessons.update((str(classroom.get("classroom_id")), lesson_id) for _, lesson_id in unique_lessons)

                def resolve_info(item: Tuple[Dict[str, Any], str]) -> Tuple[Dict[str, Any], str, Optional[Dict[str, Any]]]:
                    leaf, lesson_id = item
                    return leaf, lesson_id, get_lesson_info(client, lesson_id, context)

                lesson_details = pool.map(resolve_info, unique_lessons)
        finally:
            client.auto_save = True

        for leaf, lesson_id, info in lesson_details:
            lesson_name = (info or {}).get("lessonName") or leaf.get("name") or lesson_id
            if not include_checkin and is_checkin_lesson_name(lesson_name):
                eprint(f"  跳过考勤/签到记录：{lesson_name}")
                continue
            presentation_ids = [str(x) for x in ((info or {}).get("presentationIds") or []) if x]
            if not presentation_ids:
                presentation_id = leaf.get("presentation_id") or leaf.get("presentationId") or leaf.get("ppt_id")
                if presentation_id:
                    presentation_ids = [str(presentation_id)]
            if not presentation_ids:
                continue
            lessons.append(
                LessonRecord(
                    classroom=classroom,
                    lesson_id=str(info.get("lessonId") or lesson_id),
                    lesson_name=lesson_name,
                    activity_id=info.get("activityId"),
                    presentation_ids=presentation_ids,
                )
            )
            eprint(f"  发现课件：{lessons[-1].lesson_name} ({len(presentation_ids)} 个 presentation)")
    return lessons


class PdfWriter:
    def __init__(self) -> None:
        self.objects: List[bytes] = []

    def add_object(self, data: bytes) -> int:
        self.objects.append(data)
        return len(self.objects)

    def write(self, path: Path, page_refs: List[int]) -> None:
        pages_obj = len(self.objects) + 1
        catalog_obj = len(self.objects) + 2
        kids = " ".join(f"{ref} 0 R" for ref in page_refs)
        self.add_object(f"<< /Type /Pages /Kids [{kids}] /Count {len(page_refs)} >>".encode("ascii"))
        self.add_object(f"<< /Type /Catalog /Pages {pages_obj} 0 R >>".encode("ascii"))
        with path.open("wb") as f:
            f.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
            offsets = [0]
            for i, obj in enumerate(self.objects, start=1):
                offsets.append(f.tell())
                f.write(f"{i} 0 obj\n".encode("ascii"))
                f.write(obj)
                f.write(b"\nendobj\n")
            xref_at = f.tell()
            f.write(f"xref\n0 {len(self.objects) + 1}\n".encode("ascii"))
            f.write(b"0000000000 65535 f \n")
            for offset in offsets[1:]:
                f.write(f"{offset:010d} 00000 n \n".encode("ascii"))
            f.write(
                (
                    "trailer\n"
                    f"<< /Size {len(self.objects) + 1} /Root {catalog_obj} 0 R >>\n"
                    "startxref\n"
                    f"{xref_at}\n"
                    "%%EOF\n"
                ).encode("ascii")
            )


def pdf_stream(dictionary: bytes, data: bytes) -> bytes:
    return dictionary + b"\nstream\n" + data + b"\nendstream"


def jpeg_size(data: bytes) -> Tuple[int, int, int]:
    if not data.startswith(b"\xff\xd8"):
        raise ValueError("not a JPEG image")
    i = 2
    while i < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        while i < len(data) and data[i] == 0xFF:
            i += 1
        marker = data[i]
        i += 1
        if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            continue
        if i + 2 > len(data):
            break
        length = int.from_bytes(data[i : i + 2], "big")
        if marker in {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}:
            height = int.from_bytes(data[i + 3 : i + 5], "big")
            width = int.from_bytes(data[i + 5 : i + 7], "big")
            components = data[i + 7]
            return width, height, components
        i += length
    raise ValueError("JPEG dimensions not found")


def color_space(components: int) -> str:
    if components == 1:
        return "/DeviceGray"
    if components == 3:
        return "/DeviceRGB"
    if components == 4:
        return "/DeviceCMYK"
    raise ValueError(f"unsupported JPEG component count: {components}")


def download_image(url: str, path: Path) -> None:
    if path.exists() and path.stat().st_size > 0:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    last_error: Optional[BaseException] = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
                    "Referer": BASE_URL + "/",
                },
            )
            with urllib.request.urlopen(req, timeout=45) as response:
                data = response.read()
            if not data.startswith(b"\xff\xd8"):
                raise ValueError(f"unexpected image response: {data[:30]!r}")
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_bytes(data)
            tmp.replace(path)
            return
        except Exception as exc:
            last_error = exc
            time.sleep(1.5 * (attempt + 1))
    raise ApiError(f"download image failed: {url} ({last_error})")


def build_pdf(image_paths: List[Path], output_path: Path) -> None:
    writer = PdfWriter()
    page_refs: List[int] = []
    for page_number, image_path in enumerate(image_paths, start=1):
        data = image_path.read_bytes()
        width, height, components = jpeg_size(data)
        image_obj = writer.add_object(
            pdf_stream(
                (
                    "<< /Type /XObject /Subtype /Image "
                    f"/Width {width} /Height {height} "
                    f"/ColorSpace {color_space(components)} /BitsPerComponent 8 "
                    f"/Filter /DCTDecode /Length {len(data)} >>"
                ).encode("ascii"),
                data,
            )
        )
        command = f"q {width} 0 0 {height} 0 0 cm /Im{page_number} Do Q\n".encode("ascii")
        content_obj = writer.add_object(pdf_stream(f"<< /Length {len(command)} >>".encode("ascii"), command))
        page_obj = writer.add_object(
            (
                "<< /Type /Page "
                f"/Parent {{pages}} 0 R "
                f"/MediaBox [0 0 {width} {height}] "
                f"/Resources << /XObject << /Im{page_number} {image_obj} 0 R >> >> "
                f"/Contents {content_obj} 0 R >>"
            ).encode("ascii")
        )
        page_refs.append(page_obj)
    pages_obj_num = len(writer.objects) + 1
    for ref in page_refs:
        writer.objects[ref - 1] = writer.objects[ref - 1].replace(b"{pages}", str(pages_obj_num).encode("ascii"))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    writer.write(output_path, page_refs)


def lesson_output_path(base_dir: Path, lesson: LessonRecord, presentation_id: str, multiple: bool) -> Path:
    classroom = lesson.classroom
    course_name = sanitize_filename(classroom.get("course_name") or "未知课程")
    class_name = sanitize_filename(classroom.get("classroom_name") or classroom.get("classroom_id") or "未知班级")
    lesson_name = sanitize_filename(lesson.lesson_name or lesson.lesson_id)
    file_name = f"{lesson_name}.pdf"
    if multiple:
        file_name = f"{lesson_name} - {presentation_id}.pdf"
    return base_dir / course_name / class_name / file_name


def download_lesson(client: YktClient, lesson: LessonRecord, output_dir: Path, force: bool = False) -> List[Path]:
    context = {
        "classroom_id": lesson.classroom.get("classroom_id"),
        "university_id": lesson.classroom.get("university_id"),
        "platform_id": lesson.classroom.get("platform_id"),
    }
    client.set_context(context.get("classroom_id"), context.get("university_id"), context.get("platform_id"))
    outputs: List[Path] = []
    for presentation_id in lesson.presentation_ids:
        output_path = lesson_output_path(output_dir, lesson, presentation_id, len(lesson.presentation_ids) > 1)
        if output_path.exists() and output_path.stat().st_size > 0 and not force:
            print(f"已存在，跳过：{output_path}")
            outputs.append(output_path)
            continue
        slides = get_ppt_slides(client, lesson.lesson_id, presentation_id, context)
        if not slides:
            eprint(f"  无可下载课件页，跳过：{lesson.lesson_name} / {presentation_id}")
            continue
        image_dir = CACHE_DIR / "images" / lesson.lesson_id / presentation_id
        image_paths: List[Path] = []
        for slide in slides:
            index = int(slide.get("index") or (len(image_paths) + 1))
            image_path = image_dir / f"{index:03d}.jpg"
            download_image(slide["cover"], image_path)
            image_paths.append(image_path)
        build_pdf(image_paths, output_path)
        print(f"已生成：{output_path} ({len(slides)} 页)")
        outputs.append(output_path)
    return outputs


def command_status(_: argparse.Namespace) -> None:
    client = YktClient()
    profile = client.check_status()
    print(json.dumps(profile, ensure_ascii=False, indent=2))


def command_import_cookie(args: argparse.Namespace) -> None:
    cookie = args.cookie or os.environ.get("YKT_COOKIE")
    if not cookie:
        raise ApiError("请通过 --cookie 或环境变量 YKT_COOKIE 提供 Cookie 字符串")
    client = YktClient()
    client.import_cookie(cookie, save=True)
    profile = client.check_status()
    SESSION_FILE.write_text(json.dumps({"host": HOST, "user": profile, "saved_at": int(time.time())}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Cookie 导入成功：{profile.get('name')} ({profile.get('schoolNumber') or profile.get('id')})")


def command_list_courses(args: argparse.Namespace) -> None:
    client = YktClient()
    if args.cookie or os.environ.get("YKT_COOKIE"):
        client.import_cookie(args.cookie or os.environ["YKT_COOKIE"], save=False)
    client.check_status()
    classrooms = discover_classrooms(client, include_archived=args.include_archived)
    if args.limit:
        classrooms = classrooms[: args.limit]
    for item in classrooms:
        print(
            json.dumps(
                {
                    "classroom_id": item.get("classroom_id"),
                    "course_name": item.get("course_name"),
                    "classroom_name": item.get("classroom_name"),
                    "teacher_name": item.get("teacher_name"),
                    "source": item.get("source"),
                },
                ensure_ascii=False,
            )
        )
    print(f"共 {len(classrooms)} 个课堂")


def lessons_from_urls(client: YktClient, urls: List[str]) -> List[LessonRecord]:
    records: List[LessonRecord] = []
    for url in urls:
        parsed = parse_lesson_report_url(url)
        if not parsed:
            eprint(f"无法识别课堂报告 URL，跳过：{url}")
            continue
        classroom_id, lesson_id, activity_id = parsed
        classroom = {
            "classroom_id": classroom_id,
            "classroom_name": classroom_id,
            "course_name": "从URL下载",
            "university_id": None,
            "platform_id": 3,
        }
        context = {"classroom_id": classroom_id, "platform_id": 3}
        info = get_lesson_info(client, lesson_id, context)
        if not info:
            eprint(f"无法读取课件信息，跳过：{url}")
            continue
        records.append(
            LessonRecord(
                classroom=classroom,
                lesson_id=str(info.get("lessonId") or lesson_id),
                lesson_name=info.get("lessonName") or lesson_id,
                activity_id=info.get("activityId") or activity_id,
                presentation_ids=[str(x) for x in (info.get("presentationIds") or []) if x],
            )
        )
    return records


def command_download(args: argparse.Namespace) -> None:
    client = YktClient()
    if args.cookie or os.environ.get("YKT_COOKIE"):
        client.import_cookie(args.cookie or os.environ["YKT_COOKIE"], save=False)
    client.check_status()

    output_dir = Path(args.output_dir).expanduser().resolve()
    if args.from_url:
        lessons = lessons_from_urls(client, args.from_url)
    else:
        classrooms = discover_classrooms(client, include_archived=args.include_archived)
        if args.classroom_id:
            wanted = set(str(x) for x in args.classroom_id)
            classrooms = [item for item in classrooms if str(item.get("classroom_id")) in wanted]
            known = {str(item.get("classroom_id")) for item in classrooms}
            for cid in sorted(wanted - known):
                classrooms.append(
                    {
                        "classroom_id": cid,
                        "classroom_name": cid,
                        "course_name": cid,
                        "university_id": args.university_id,
                        "platform_id": args.platform_id,
                        "source": "manual",
                    }
                )
        lessons = discover_lessons(
            client,
            classrooms,
            limit=args.limit_classrooms,
            include_checkin=args.include_checkin,
        )

    if args.dry_run:
        for lesson in lessons:
            print(
                json.dumps(
                    {
                        "classroom_id": lesson.classroom.get("classroom_id"),
                        "course_name": lesson.classroom.get("course_name"),
                        "lesson_id": lesson.lesson_id,
                        "lesson_name": lesson.lesson_name,
                        "presentation_ids": lesson.presentation_ids,
                    },
                    ensure_ascii=False,
                )
            )
        print(f"共发现 {len(lessons)} 节有课件的课")
        return

    outputs: List[str] = []
    for i, lesson in enumerate(lessons, start=1):
        eprint(f"[{i}/{len(lessons)}] 下载课件：{lesson.lesson_name}")
        for path in download_lesson(client, lesson, output_dir, force=args.force):
            outputs.append(str(path))

    manifest = {
        "downloaded_at": int(time.time()),
        "output_dir": str(output_dir),
        "files": outputs,
        "lessons": len(lessons),
    }
    manifest_path = output_dir / "download-manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"完成：共 {len(outputs)} 个 PDF")
    print(f"清单：{manifest_path}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="长江雨课堂课件批量下载 CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    login = sub.add_parser("login", help="微信扫码登录并保存登录态")
    login.add_argument("--timeout", type=int, default=180, help="等待扫码确认的秒数，默认 180")
    login.add_argument("--no-open-qr", dest="open_qr", action="store_false", help="不要自动打开二维码图片")
    login.set_defaults(func=login_with_wechat, open_qr=True)

    status = sub.add_parser("status", help="检查当前登录态")
    status.set_defaults(func=command_status)

    imp = sub.add_parser("import-cookie", help="导入浏览器 Cookie 作为登录态")
    imp.add_argument("--cookie", help="Cookie 字符串；也可用环境变量 YKT_COOKIE")
    imp.set_defaults(func=command_import_cookie)

    ls = sub.add_parser("list-courses", help="列出当前账号可访问的课堂")
    ls.add_argument("--include-archived", action="store_true", help="同时列出归档/待归档课堂")
    ls.add_argument("--limit", type=int, help="最多显示多少条")
    ls.add_argument("--cookie", help=argparse.SUPPRESS)
    ls.set_defaults(func=command_list_courses)

    dl = sub.add_parser("download", help="下载课件并合成 PDF")
    dl.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR), help=f"输出目录，默认 {DEFAULT_OUTPUT_DIR}")
    dl.add_argument("--include-archived", action="store_true", help="同时扫描归档/待归档课堂")
    dl.add_argument("--classroom-id", action="append", help="只下载指定课堂，可重复")
    dl.add_argument("--from-url", action="append", help="从 student-lesson-report URL 下载，可重复")
    dl.add_argument("--university-id", help="手工指定 classroom-id 时可补充 university_id")
    dl.add_argument("--platform-id", default=3, help="手工指定 classroom-id 时可补充 platform_id，默认 3")
    dl.add_argument("--limit-classrooms", type=int, help="调试用：最多扫描多少个课堂")
    dl.add_argument("--dry-run", action="store_true", help="只列出将下载的课件，不生成 PDF")
    dl.add_argument("--force", action="store_true", help="已存在 PDF 时强制重新生成")
    dl.add_argument("--include-checkin", action="store_true", help="包含名称里带考勤/签到/点名的课堂记录")
    dl.add_argument("--cookie", help=argparse.SUPPRESS)
    dl.set_defaults(func=command_download)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        args.func(args)
        return 0
    except ApiError as exc:
        eprint(f"错误：{exc}")
        return 1
    except KeyboardInterrupt:
        eprint("已取消。")
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
