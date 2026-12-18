#!/usr/bin/env python3
"""Generate the H4 signed-APK cleanup allowlist from a verified H4 release ZIP.
This is a maintainer-only reproducibility tool, never run on a user directory.
Use exactly the pinned public release input; refuse other archives.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import zipfile

PINNED_H4 = "0185424e46ea04188c48a7c9f979339d14d934ce54c6fd7f2ad75f6c3bba0744"


PINNED_H3 = '0e446856ae8d2398fc603f669cc78e6c6946c98d90989dc84047c5ce53548515'


def archive_tree(path, pinned):
    with open(path, "rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    if digest != pinned:
        raise ValueError("not the pinned H4 runtime ZIP")
    tree = {}
    with zipfile.ZipFile(path) as archive:
        for row in archive.infolist():
            parts = row.filename.split("/")
            if any(not p or p in (".", "..") or "\\" in p for p in parts):
                raise ValueError("invalid input path")
            here = tree
            for p in parts[:-1]:
                here = here.setdefault(p, {})
            if parts[-1] in here:
                raise ValueError("duplicate entry")
            with archive.open(row) as src:
                here[parts[-1]] = (row.file_size, hashlib.file_digest(src, "sha256").hexdigest())
    tree[".installed-sha256"] = (64, hashlib.sha256(digest.encode("ascii")).hexdigest())
    return tree


def generate(h3,h4):
    # Intern identical files and nested packages. No personal or source bytes.
    records, index = [], {}
    def put(node):
        if isinstance(node, dict):
            node = tuple((key, put(value)) for key, value in sorted(node.items()))
        if node not in index:
            index[node] = len(records)
            records.append(node)
        return index[node]
    roots = [put(archive_tree(h4,PINNED_H4)), put(archive_tree(h3,PINNED_H3))]
    payload = json.dumps([roots, records], separators=(",", ":"), ensure_ascii=True).encode()
    return gzip.compress(payload, compresslevel=9, mtime=0)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("h3_zip", type=Path)
    cli.add_argument("h4_zip", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    args.output.write_bytes(generate(args.h3_zip,args.h4_zip))
