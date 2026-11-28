#!/usr/bin/env python3
"""Time the dith CLI over the benchmark corpus and matrix.

    scripts/bench/time-cli.py run --bin target/release/dith --corpus bench-corpus --json after.json
    scripts/bench/time-cli.py diff before.json after.json

`run` executes every case RUNS times (default 5) and records the median wall clock and the peak
resident set size of the child process (ru_maxrss, the number `/usr/bin/time -v` reports).
`diff` prints a Markdown before/after table from two `run` results.

Most cases write BMP so the timing is the decode -> preprocess -> dither pipeline and not an
encoder; the cases whose name ends in the format (`-png`, `-gif`, `-apng`) are end to end.
"""

import argparse
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

# name -> argv ({C} = corpus dir, {O} = scratch output dir). Shared with packages/diths/bench/run.ts,
# which times the same matrix on diths@0.8.1 (WebAssembly) and the pure-TypeScript core.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "cases.json"), encoding="utf-8") as _cases:
    CASES = json.load(_cases)


def run_once(argv, env):
    start = time.perf_counter()
    pid = os.posix_spawn(argv[0], argv, env, file_actions=[
        (os.POSIX_SPAWN_OPEN, 1, os.devnull, os.O_WRONLY, 0),
        (os.POSIX_SPAWN_OPEN, 2, os.devnull, os.O_WRONLY, 0),
    ])
    _, status, usage = os.wait4(pid, 0)
    elapsed = time.perf_counter() - start
    if status != 0:
        sys.exit(f"case failed (status {status}): {' '.join(argv)}")
    return elapsed, usage.ru_maxrss


def cmd_run(args):
    binary = os.path.abspath(args.bin)
    corpus = os.path.abspath(args.corpus)
    scratch = tempfile.mkdtemp(prefix="dith-bench-")
    env = dict(os.environ)
    results = {}
    try:
        for name, template in CASES.items():
            if args.filter and not any(f in name for f in args.filter.split(",")):
                continue
            argv = [binary] + [a.replace("{C}", corpus).replace("{O}", scratch) for a in template]
            times, peak = [], 0
            for _ in range(args.runs):
                elapsed, rss = run_once(argv, env)
                times.append(elapsed)
                peak = max(peak, rss)
            results[name] = {"median_s": statistics.median(times), "min_s": min(times), "peak_rss_kb": peak}
            print(f"{name:36s} {results[name]['median_s'] * 1000:9.1f} ms  (min {min(times) * 1000:8.1f})  {peak / 1024:7.0f} MB", flush=True)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    if args.json:
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump({"bin": binary, "runs": args.runs, "threads": os.environ.get("RAYON_NUM_THREADS", "default"), "cases": results}, handle, indent=1)


def cmd_diff(args):
    with open(args.before, encoding="utf-8") as handle:
        before = json.load(handle)["cases"]
    with open(args.after, encoding="utf-8") as handle:
        after = json.load(handle)["cases"]
    print("| case | before | after | speedup | peak RSS before | peak RSS after |")
    print("| --- | ---: | ---: | ---: | ---: | ---: |")
    for name, b in before.items():
        a = after.get(name)
        if a is None:
            continue
        print(f"| {name} | {b['median_s'] * 1000:.0f} ms | {a['median_s'] * 1000:.0f} ms | {b['median_s'] / a['median_s']:.2f}x | {b['peak_rss_kb'] / 1024:.0f} MB | {a['peak_rss_kb'] / 1024:.0f} MB |")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--bin", required=True)
    run.add_argument("--corpus", default="bench-corpus")
    run.add_argument("--runs", type=int, default=5)
    run.add_argument("--filter", help="comma-separated substrings; run only matching cases")
    run.add_argument("--json", help="write results to this file")
    run.set_defaults(func=cmd_run)
    diff = sub.add_parser("diff")
    diff.add_argument("before")
    diff.add_argument("after")
    diff.set_defaults(func=cmd_diff)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
