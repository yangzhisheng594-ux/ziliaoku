import unittest
from datetime import datetime

import yuketang_connector as connector


class CourseRecommendationTests(unittest.TestCase):
    def test_semester_from_classroom_name(self):
        autumn = {"classroom_name": "2026秋-[主修课程]数据结构"}
        spring = {"classroom_name": "2026春-[主修课程]数据结构"}
        self.assertGreater(connector._semester_rank(autumn, {}), connector._semester_rank(spring, {}))
        self.assertEqual(connector._semester_label(autumn, {}), "2026 年秋季学期")
        self.assertEqual(connector._semester_rank({"semester_name": "2025-2026 第二学期"}, {})[:2], (2026, 1))

    def test_autumn_2026_ranks_after_previous_semesters(self):
        current = {"course_name": "数据结构", "semester_name": "2026秋"}
        previous = {"course_name": "数据结构", "semester_name": "2025-2026 第一学期"}
        self.assertGreater(connector._semester_rank(current, {}), connector._semester_rank(previous, {}))

    def test_student_course_discovery_includes_archived_classrooms(self):
        from unittest.mock import patch
        client = type("Client", (), {"check_status": lambda self: None})()
        with patch.object(connector.ykt, "YktClient", return_value=client), patch.object(connector.ykt, "discover_classrooms", return_value=[
            {"classroom_id": "active", "source": "learning_list"},
            {"classroom_id": "old", "source": "archive"},
        ]) as discover:
            connector.clear_course_caches()
            result = connector.get_current_student_courses(refresh=True)
        self.assertEqual([item["classroom_id"] for item in result], ["active", "old"])
        discover.assert_called_once_with(client, student_only=True, include_archived=True)
        connector.clear_course_caches()

    def test_only_resolved_presentations_are_listed(self):
        from unittest.mock import patch
        classroom = {"classroom_id": "1", "classroom_name": "2026秋", "source": "learning_list"}
        tree = {"chapters": [{"id": 1001, "leaf_type": 8, "name": "课堂签到"}]}
        connector.clear_course_caches()
        with patch.object(connector, "get_current_student_courses", return_value=[classroom]), patch.object(connector.ykt, "YktClient"), patch.object(connector.ykt, "get_course_tree", return_value=tree), patch.object(connector.ykt, "discover_lessons", return_value=[]):
            courses, _ = connector.get_recommended_student_courses()
            self.assertEqual(courses, [])
        connector.clear_course_caches()

    def test_keeps_course_when_ppt_tree_exists_but_details_are_unavailable(self):
        from unittest.mock import patch
        classroom = {"classroom_id": "1", "classroom_name": "2026秋", "course_name": "生物学"}
        tree = {"chapters": [{"id": 1001, "leaf_type": 8, "name": "第1讲"}]}
        connector.clear_course_caches()
        with patch.object(connector, "get_current_student_courses", return_value=[classroom]), patch.object(connector.ykt, "YktClient"), patch.object(connector.ykt, "get_course_tree", return_value=tree), patch.object(connector.ykt, "discover_lessons", return_value=[]):
            courses, trees = connector.get_recommended_student_courses()
        self.assertEqual(len(courses), 1)
        self.assertTrue(courses[0]["resolution_pending"])
        self.assertEqual(courses[0]["courseware_count"], 1)
        self.assertEqual(trees["1"]["_resolved_lessons"], [])
        connector.clear_course_caches()

    def test_uses_current_learning_list_when_no_term_date_is_available(self):
        self.assertTrue(connector._is_recent_course({"course_name": "数据结构"}, {}, datetime(2026, 11, 4)))

    def test_rejects_explicitly_old_terms(self):
        classroom = {"course_name": "数据结构", "semester_name": "2024-2025 秋"}
        self.assertFalse(connector._is_recent_course(classroom, {}, datetime(2026, 11, 4)))

    def test_keeps_current_term_with_ppt_resource(self):
        classroom = {"course_name": "专业必修：数据结构", "semester_name": "2026-2027 秋"}
        tree = {"chapters": [{"id": 1001, "leaf_type": 8, "name": "第 1 讲"}]}
        self.assertTrue(connector._is_recent_course(classroom, tree, datetime(2026, 11, 4)))
        self.assertTrue(connector._has_courseware(tree))
        self.assertEqual(connector._courseware_count(tree), 1)

    def test_excludes_attendance_material_and_non_ppt_resources(self):
        tree = {"chapters": [
            {"id": 1001, "leaf_type": 8, "name": "课堂签到"},
            {"id": 1002, "leaf_type": 3, "name": "课程讲义"},
        ]}
        self.assertFalse(connector._has_courseware(tree))
        self.assertEqual(connector._courseware_count(tree), 0)

    def test_sorts_required_major_courses_ahead_of_other_matches(self):
        required = {"course_name": "数据结构", "is_required": True}
        elective = {"course_name": "通识选修"}
        self.assertGreater(
            connector._course_priority(required, {}),
            connector._course_priority(elective, {}),
        )


class OwnerWatchdogTests(unittest.TestCase):
    """打包后真的崩过：只 `from ctypes import wintypes` 没 `import ctypes`，
    start_owner_watchdog 一进来就 NameError，整个雨课堂连接器起不来。
    这里用本进程 pid 走一遍 Windows 分支，保证它不再抛异常。"""

    def test_watchdog_starts_without_nameerror(self):
        import os
        from unittest.mock import patch
        with patch.object(connector, "OWNER_PID", os.getpid()):
            try:
                connector.start_owner_watchdog()
            except NameError as error:  # pragma: no cover - 回归时才会命中
                self.fail(f"看护线程启动抛 NameError：{error}")


class CrossSiteGuardTests(unittest.TestCase):
    """恶意网页不许直接调本机连接器（A07：以前任意页面 POST /logout 就能把人踢下线）。"""

    class _Handler(connector.Handler):
        def __init__(self, origin: str = "", fetch_site: str = ""):
            self.headers = {"Origin": origin} if origin else {}
            if fetch_site:
                self.headers["Sec-Fetch-Site"] = fetch_site

    def _guard(self, **kwargs) -> bool:
        from unittest.mock import patch
        handler = self._Handler(**kwargs)
        with patch.object(connector.Handler, "_json") as reply:
            blocked = handler._forbidden_if_cross_site()
        self.blocked_reply = reply
        return blocked

    def test_app_own_origin_is_allowed(self):
        self.assertFalse(self._guard(origin="http://localhost:1420"))
        self.assertFalse(self._guard(origin="http://tauri.localhost"))

    def test_other_websites_are_rejected(self):
        self.assertTrue(self._guard(origin="https://evil.example.com"))
        self.assertTrue(self._guard(origin="http://127.0.0.1:9999"))

    def test_cross_site_fetch_from_own_origin_is_allowed(self):
        # 资料哭页面源是 tauri.localhost，连接器在 127.0.0.1，
        # 正常请求天然就是 cross-site。以前这里要求一律拒绝，
        # 结果扫码登录、开课、下载全部被 403 拦死。
        self.assertFalse(self._guard(origin="http://tauri.localhost", fetch_site="cross-site"))
        self.assertFalse(self._guard(origin="https://tauri.localhost", fetch_site="cross-site"))

    def test_cross_site_fetch_from_evil_origin_is_rejected(self):
        # 恶意网页照样挡住：它的 Origin 不在白名单
        self.assertTrue(self._guard(origin="https://evil.example.com", fetch_site="cross-site"))

    def test_request_without_any_origin_header_is_allowed(self):
        # 应用自身（无 Origin 的本机调用）不能被误杀
        self.assertFalse(self._guard())


class CacheEpochTests(unittest.TestCase):
    """重新登录/登出时的清缓存不再等正在跑的抓取（A06）。"""

    def test_clear_bumps_epoch_and_empties_cache(self):
        connector.recommendation_cache["courses"] = [{"classroom_id": "1"}]
        before = connector.current_cache_epoch()
        connector.clear_course_caches()
        self.assertEqual(connector.current_cache_epoch(), before + 1)
        self.assertEqual(connector.recommendation_cache["courses"], [])

    def test_stale_fetch_does_not_write_back_after_clear(self):
        import threading
        from unittest.mock import patch
        classroom = {"classroom_id": "1", "classroom_name": "2026秋", "course_name": "生物学"}
        tree = {"chapters": [{"id": 1001, "leaf_type": 8, "name": "第1讲"}]}
        connector.clear_course_caches()
        cleared = threading.Event()

        def slow_tree(_client, _classroom):
            # 抓取途中用户重新登录，缓存被清
            connector.clear_course_caches()
            cleared.set()
            return tree

        with patch.object(connector, "get_current_student_courses", return_value=[classroom]), \
                patch.object(connector.ykt, "YktClient"), \
                patch.object(connector.ykt, "get_course_tree", side_effect=slow_tree), \
                patch.object(connector.ykt, "discover_lessons", return_value=[]):
            courses, trees = connector.get_recommended_student_courses(refresh=True)
        self.assertTrue(cleared.is_set())
        # 返回值照常给本次调用方，但不许把旧结果塞回缓存
        self.assertEqual(len(courses), 1)
        self.assertEqual(connector.recommendation_cache["courses"], [])
        self.assertEqual(connector.recommendation_cache["trees"], {})

    def test_clear_does_not_wait_for_a_running_fetch(self):
        import threading
        # 模拟「抓取占着锁」的情况：清缓存必须立刻返回
        with connector.recommendation_lock:
            done = threading.Event()

            def clear():
                connector.clear_course_caches()
                done.set()

            worker = threading.Thread(target=clear, daemon=True)
            worker.start()
            finished = done.wait(timeout=1.5)
        self.assertTrue(finished, "清缓存被推荐缓存锁卡住了")


if __name__ == "__main__":
    unittest.main()
