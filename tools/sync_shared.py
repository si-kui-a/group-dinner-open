#!/usr/bin/env python3
"""Keep the logic shared with the original dinner site identical (this repo is the source).

Usage:
    python tools/sync_shared.py OLD_REPO_DIR            # copy shared files over
    python tools/sync_shared.py OLD_REPO_DIR --check    # exit 1 if any shared file differs

Shared = pure logic, plan-card rendering (view.js), menu data, styles and their tests. Backend (store.js), app.js (entry and
page wiring) and index.html differ on purpose and are never touched.
"""
import argparse
import shutil
import sys
from pathlib import Path

SHARED = ["core.js", "menu-data.js", "view.js", "style.css", "tests/core.test.mjs", "tests/calc.test.mjs", "tests/slots.test.mjs", "share-card.js", "tests/share-card.test.mjs", "scroll-fab.js", "tests/scroll-fab.test.mjs", "tests/normalize.test.mjs", "tests/sanitize-cfg.test.mjs", "tests/split-days.test.mjs"]
HERE = Path(__file__).resolve().parent.parent


def _norm(p: Path) -> bytes:
    # Line endings follow each checkout (CRLF vs LF); compare content only.
    return p.read_bytes().replace(b"\r\n", b"\n")


def differing(src: Path, dst: Path):
    """Shared files whose content differs (or is missing) in dst."""
    out = []
    for rel in SHARED:
        a, b = src / rel, dst / rel
        if not a.is_file():
            raise SystemExit("missing in source: " + rel)
        if not b.is_file() or _norm(a) != _norm(b):
            out.append(rel)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("old_repo")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args(argv)
    dst = Path(args.old_repo)
    if not dst.is_dir():
        raise SystemExit("not a directory: " + args.old_repo)
    diff = differing(HERE, dst)
    if args.check:
        print("DRIFT: " + ", ".join(diff) if diff else "IN SYNC")
        return 1 if diff else 0
    for rel in diff:
        (dst / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(HERE / rel, dst / rel)
    print("copied: " + (", ".join(diff) if diff else "nothing (already in sync)"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
