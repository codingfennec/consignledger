#!/usr/bin/env python3
"""csvstats -- per-column summary statistics for a flat CSV file."""
import argparse
import csv
import json
import statistics
import sys

NUMERIC = ("mean", "median", "min", "max")


def summarize(name, values):
    """Summary statistics for one column given its raw cell values."""
    filled = [v for v in values if v.strip()]
    nums = []
    for v in filled:
        try:
            nums.append(float(v))
        except ValueError:
            pass
    out = {"column": name, "values": len(values), "missing": len(values) - len(filled),
           "distinct": len(set(filled)), "numeric": len(nums)}
    if nums:
        out.update(mean=statistics.fmean(nums), median=statistics.median(nums),
                   min=min(nums), max=max(nums),
                   stdev=statistics.stdev(nums) if len(nums) > 1 else 0.0)
    return out


def summarize_rows(header, rows):
    """Summarize every column of header across the given data rows."""
    return [summarize(h, [r[i] if i < len(r) else "" for r in rows])
            for i, h in enumerate(header)]


def render_table(rows):
    """Format summary rows as a plain-text table."""
    head = ("column", "values", "missing", "distinct", "numeric") + NUMERIC
    out = ["  ".join(f"{h:>8}" for h in head)]
    for r in rows:
        cells = [r["column"], str(r["values"]), str(r["missing"]),
                 str(r["distinct"]), str(r["numeric"])]
        cells += ["-" if k not in r else f"{r[k]:g}" for k in NUMERIC]
        out.append("  ".join(f"{c:>8}" for c in cells))
    return "\n".join(out)


def read_csv(path, delimiter):
    """Read a CSV file ('-' for stdin) and return (header, rows)."""
    src = sys.stdin if path == "-" else open(path, newline="", encoding="utf-8")
    try:
        rows = [r for r in csv.reader(src, delimiter=delimiter) if r]
    except csv.Error as exc:
        sys.exit(f"csvstats: malformed CSV: {exc}")
    finally:
        if src is not sys.stdin:
            src.close()
    if not rows:
        sys.exit("csvstats: input has no header row")
    return rows[0], rows[1:]


def main(argv=None):
    """CLI entry point; returns 0 on success, exits with a message on error."""
    p = argparse.ArgumentParser(description="Summarize the columns of a CSV file.")
    p.add_argument("path", help="CSV file to read ('-' for stdin)")
    p.add_argument("--json", action="store_true", help="print JSON instead of a table")
    p.add_argument("--delimiter", default=",", help="field delimiter (default ',')")
    a = p.parse_args(argv)
    if len(a.delimiter) != 1:
        p.error("--delimiter must be a single character")
    try:
        header, rows = read_csv(a.path, a.delimiter)
    except OSError as exc:
        sys.exit(f"csvstats: cannot read {a.path}: {exc}")
    results = summarize_rows(header, rows)
    print(json.dumps(results, indent=2) if a.json else render_table(results))
    return 0


if __name__ == "__main__":
    sys.exit(main())