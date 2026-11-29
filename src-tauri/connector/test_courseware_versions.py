import unittest
from yuketang_connector import classify_courseware


def row(pid, pages):
    return {"lesson_id": "lesson", "presentation_id": pid,
            "page_count": len(pages), "_pages": tuple(pages)}


class CoursewareVersionTests(unittest.TestCase):
    def test_keeps_longest_and_skips_identical_and_contained_versions(self):
        rows = classify_courseware([row("short", ["a", "b"]),
                                   row("full", ["a", "b", "c"]),
                                   row("copy", ["a", "b", "c"])])
        self.assertEqual(rows[0]["duplicate_of"], "lesson:full")
        self.assertNotIn("duplicate_of", rows[1])
        self.assertEqual(rows[2]["duplicate_of"], "lesson:full")
        self.assertNotIn("_pages", rows[0])

    def test_same_name_or_same_page_count_is_not_enough(self):
        rows = classify_courseware([row("one", ["a", "b"]), row("two", ["c", "d"])])
        self.assertTrue(all("duplicate_of" not in item for item in rows))

    def test_unknown_pages_and_shared_cover_are_preserved(self):
        rows = classify_courseware([row("unknown", []), row("cover", ["a"]), row("full", ["a", "b"])])
        self.assertTrue(all("duplicate_of" not in item for item in rows))

    def test_page_order_and_repeated_pages_must_match(self):
        rows = classify_courseware([row("reverse", ["b", "a"]),
                                   row("repeated", ["a", "a"]), row("full", ["a", "b", "c"])])
        self.assertTrue(all("duplicate_of" not in item for item in rows))


if __name__ == "__main__":
    unittest.main()
