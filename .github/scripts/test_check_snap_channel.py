#!/usr/bin/env python3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("check-snap-channel.py")


class CheckSnapChannelTests(unittest.TestCase):
    def run_check(self, text, channel="beta", with_output=False):
        with tempfile.TemporaryDirectory() as directory:
            status = Path(directory) / "status.txt"
            status.write_text(text)
            output = Path(directory) / "github-output.txt"
            command = [sys.executable, str(SCRIPT), "--channel", channel, "--status", str(status)]
            if with_output:
                command += ["--output", str(output)]
            result = subprocess.run(command, capture_output=True, text=True, check=False)
            return result, output.read_text() if output.exists() else ""

    def test_accepts_expected_latest_channel(self):
        result, _ = self.run_check(
            "Track Arch Channel Version Revision\nlatest amd64 beta 1.2.3 14\n",
            channel="beta",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Verified latest/beta", result.stdout)

    def test_accepts_fully_qualified_channel_cell(self):
        result, _ = self.run_check(
            "Track Arch Channel Version Revision\nlatest amd64 latest/candidate 1.2.3 14\n",
            channel="candidate",
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_missing_channel(self):
        result, _ = self.run_check(
            "Track Arch Channel Version Revision\nlatest amd64 beta 1.2.3 14\n",
            channel="stable",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No latest/stable release found", result.stderr)

    def test_writes_single_store_version_for_release_tag(self):
        result, output = self.run_check(
            "Track Arch Channel Version Revision\nlatest amd64 stable 1.2.3 14\nlatest arm64 stable 1.2.3 15\n",
            channel="stable",
            with_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(output, "version=1.2.3\n")

    def test_rejects_inconsistent_architecture_versions(self):
        result, _ = self.run_check(
            "Track Arch Channel Version Revision\nlatest amd64 stable 1.2.3 14\nlatest arm64 stable 1.2.4 15\n",
            channel="stable",
            with_output=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Expected one version", result.stderr)

    def test_rejects_unrecognized_status_layout(self):
        result, _ = self.run_check("no status table here\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Track/Channel columns missing", result.stderr)


if __name__ == "__main__":
    unittest.main()
