"""Tests for csvstats."""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

import csvstats


class SummarizeTest(unittest.TestCase):
    def test_numeric_column(self):
        s = csvstats.summarize("n", ["1", "2", "3", "4"])
        self.assertEqual((s["values"], s["missing"], s["numeric"]), (4, 0, 4))
        self.assertEqual((s["mean"], s["median"]), (2.5, 2.5))
        self.assertEqual((s["min"], s["max"]), (1.0, 4.0))
        self.assertAlmostEqual(s["stdev"], 1.2909944487358056)

    def test_blank_and_text_cells(self):
        s = csvstats.summarize("c", ["a", "", "  ", "b", "a"])
        self.assertEqual((s["missing"], s["distinct"], s["numeric"]), (2, 2, 0))
        self.assertNotIn("mean", s)
        self.assertEqual(csvstats.summarize("x", ["7"])["stdev"], 0.0)

    def test_mixed_column_keeps_only_numbers(self):
        s = csvstats.summarize("m", ["1", "x", "2.5"])
        self.assertEqual((s["numeric"], s["mean"], s["distinct"]), (2, 1.75, 3))


class RenderTest(unittest.TestCase):
    def test_rows_and_table(self):
        rows = csvstats.summarize_rows(["a", "b"], [["1", "a"], ["2"], ["3", "b"]])
        self.assertEqual([r["values"] for r in rows], [3, 3])
        self.assertEqual(rows[0]["mean"], 2.0)
        self.assertEqual((rows[1]["missing"], rows[1]["numeric"]), (1, 0))
        lines = csvstats.render_table(rows).splitlines()
        self.assertEqual(lines[0].split()[:5], ["column", "values", "missing", "distinct", "numeric"])
        self.assertIn("2", lines[1])
        self.assertIn("-", lines[2])


class CliTest(unittest.TestCase):
    def setUp(self):
        self.csv = self.write("name,score,city\nana,3,tunis\nbo,5,\nCy,7.5,paris\n")
        self.semi = self.write("a;b\n1;2\n3;4\n")

    def write(self, text):
        fd, path = tempfile.mkstemp(suffix=".csv")
        self.addCleanup(os.unlink, path)
        with os.fdopen(fd, "w", newline="") as fh:
            fh.write(text)
        return path

    def call(self, *argv):
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(csvstats.main(list(argv)), 0)
        return buf.getvalue()

    def test_json_output(self):
        d = json.loads(self.call(self.csv, "--json"))
        self.assertEqual((d[0]["column"], d[0]["values"], d[0]["missing"]), ("name", 3, 0))
        self.assertAlmostEqual(d[1]["mean"], 15.5 / 3)
        self.assertEqual((d[1]["min"], d[1]["max"], d[1]["numeric"]), (3.0, 7.5, 3))
        self.assertEqual((d[2]["missing"], d[2]["distinct"]), (1, 2))
        self.assertIn("score", self.call(self.csv))

    def test_stdin_and_delimiter(self):
        sys.stdin = open(self.semi, newline="")
        d = json.loads(self.call("-", "--delimiter", ";", "--json"))
        self.assertEqual([r["column"] for r in d], ["a", "b"])
        self.assertEqual(d[0]["mean"], 2.0)

    def test_error_paths_exit(self):
        for argv in ([self.write("")], ["/nonexistent/csvstats.csv"], [self.csv, "--delimiter", "||"]):
            with self.assertRaises(SystemExit):
                csvstats.main(argv)


if __name__ == "__main__":
    unittest.main()