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


if __name__ == "__main__":
    unittest.main()
