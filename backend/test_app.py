import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

os.environ["REDIS_URL"] = "redis://localhost:6379"
import app
from convert import check_record, convert, get_ffmpeg_exe


class TestFile(unittest.TestCase):
    def setUp(self):
        self.client = app.app.test_client()
        self.payload = {"id": "0" * 32, "mode": "mp4", "quality": "720"}

    def send(self):
        return self.client.post("/file", data=json.dumps(self.payload), headers={"Origin": app.ORIGIN})

    def test_validation(self):
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.client.post("/file", json=self.payload).status_code, 403)
        for key, val in (("quality", []), ("mode", "wav"), ("id", "https://example.org/")):
            with patch.dict(self.payload, {key: val}):
                self.assertEqual(self.send().status_code, 400)
        for record in ({"duration": 901}, {"has_drm": True}, {"is_live": True}):
            self.assertRaises(ValueError, check_record, record)

    @patch("app.reserve", return_value=False)
    def test_limit(self, reserve):
        self.assertEqual(self.send().status_code, 429)

    @patch("app.reserve", side_effect=[True, True, True, True, True, False])
    def test_download(self, reserve):
        def job(command, cwd, **kwargs):
            Path(cwd, "result.mp4").write_bytes(b"test")
            return subprocess.CompletedProcess(command, 0, b'{"title":"demo"}')

        with patch("app.subprocess.run", job):
            response = self.send()
            self.assertEqual(response.data, b"test")
            self.assertEqual(response.headers["X-Filename"], "demo.mp4")
            self.assertEqual(self.send().status_code, 429)

    def test_convert(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "sample.ts"
            subprocess.run([get_ffmpeg_exe(), "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:d=1",
                            "-f", "lavfi", "-i", "anoisesrc=d=1:r=44100:a=0.01", "-c:v", "libx264",
                            "-c:a", "aac", str(source)], check=True)
            for fmt in ("mp4", "mp3"):
                target = source.with_suffix("." + fmt)
                convert(source, target, fmt, "128")
                flags = ["-map", "0:v"] if fmt == "mp4" else []
                subprocess.run([get_ffmpeg_exe(), "-v", "error", "-i", str(target), *flags,
                                "-map", "0:a", "-f", "null", "-"], check=True)
