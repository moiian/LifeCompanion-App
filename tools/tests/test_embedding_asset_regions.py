"""Exercise the production mmap bounds and descriptor-relative reclamation on synthetic files."""
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]


class EmbeddingAssetTests(unittest.TestCase):
    def test_native_pins_track_offline_model_and_reference(self):
        model = json.loads((ROOT / "tools/embedding.lock.json").read_text())["model"]
        spec = {"model": model, "tokenizer": "xlm-roberta-sentencepiece-offset1",
                "pooling": "attention-mask-mean-l2", "queryPrefix": "query: ", "documentPrefix": "passage: "}
        fingerprint = hashlib.sha256(json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        java = (ROOT / "app/src/main/java/io/droyagent/app/embedding/NativeEmbeddingEngine.java").read_text()
        legacy = (ROOT / "app/src/main/cpp/embedding/legacy_assets.h").read_text()
        jni = (ROOT / "app/src/main/cpp/embedding/embedding_jni.cpp").read_text()
        self.assertIn(fingerprint, java)
        self.assertIn(fingerprint, legacy)
        self.assertEqual(fingerprint, json.loads(
            (ROOT / "app/src/androidTest/assets/embedding-reference.json").read_text())["fingerprint"])
        for item in model["files"]:
            self.assertIn(item["sha256"], java)
            self.assertIn(str(item["bytes"]), java)
            self.assertIn(str(item["bytes"]), jni)

    @unittest.skipUnless(sys.platform.startswith("linux") and shutil.which("c++"), "needs Linux C++17")
    def test_maps_and_reclaims_only_verified_regular_files(self):
        with tempfile.TemporaryDirectory() as temp:
            binary = pathlib.Path(temp) / "fixture"
            subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                            "-I", str(ROOT / "app/src/main/cpp/embedding"),
                            str(ROOT / "tools/tests/fixtures/embedding_asset_regions.cpp"),
                            "-o", str(binary)], check=True)
            subprocess.run([str(binary), temp], check=True)
