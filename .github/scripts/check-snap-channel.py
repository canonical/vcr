#!/usr/bin/env python3
"""Verify a channel is present in `snapcraft status` output."""

import argparse
import re
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--channel", required=True, help="risk/channel name, e.g. beta or candidate")
    parser.add_argument("--status", required=True, type=Path, help="file containing snapcraft status output")
    parser.add_argument("--output", type=Path, help="optional GitHub Actions output file for the channel version")
    args = parser.parse_args()

    text = re.sub(r"\x1b\[[0-9;]*m", "", args.status.read_text())
    rows = [line.split() for line in text.splitlines()]
    header = next((row for row in rows if "Track" in row and "Channel" in row), None)
    if not header:
        print("Could not parse snapcraft status output (Track/Channel columns missing)", file=sys.stderr)
        return 2

    track_index, channel_index = header.index("Track"), header.index("Channel")
    version_index = header.index("Version") if "Version" in header else None
    matching = [
        row for row in rows
        if len(row) > max(track_index, channel_index)
        and row[track_index] == "latest"
        and row[channel_index].removeprefix("latest/") == args.channel
    ]
    if not matching:
        print(f"No latest/{args.channel} release found", file=sys.stderr)
        return 1

    versions = {
        row[version_index]
        for row in matching
        if version_index is not None and len(row) > version_index
    }
    if args.output:
        if len(versions) != 1:
            print(f"Expected one version in latest/{args.channel}, found: {sorted(versions)}", file=sys.stderr)
            return 1
        with args.output.open("a") as output:
            output.write(f"version={next(iter(versions))}\n")

    print(f"Verified latest/{args.channel}" + (f" ({', '.join(sorted(versions))})" if versions else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
