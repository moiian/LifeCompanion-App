"""Verify the actual release ZIP in an isolated tree, using production link restoration."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "runtime/generated/assets"
FIXTURE = ROOT / "tools/tests/release"


def main():
    with tempfile.TemporaryDirectory(prefix="droy-unpacked-") as tmp:
        base = Path(tmp)
        tree = base / "runtime"
        tree.mkdir()
        archive = ASSETS / "dsh-runtime.zip"
        with archive.open("rb") as src:
            h = hashlib.sha256()
            for block in iter(lambda: src.read(1 << 20), b""):
                h.update(block)
        assert h.hexdigest() == json.loads((ASSETS / "dsh-runtime.json").read_text())["sha256"]
        with zipfile.ZipFile(archive) as z:
            assert not any(p.startswith("mobile/") for p in z.namelist())
            names = z.read("zod-links-v1.txt").decode("ascii").splitlines()
            assert 2 <= len(names) <= 50
            copies = {p.split("/")[2] for p in z.namelist() if p.startswith("node_modules/@deepseek-ai/")
                      and p.endswith("/node_modules/zod/package.json") and p.split("/")[2] in names}
            assert copies == {names[0]}, copies
            z.extractall(tree)
        subprocess.run(["java", "-m", "jdk.compiler/com.sun.tools.javac.Main", "-d", base,
                        ROOT / "app/src/main/java/io/droyagent/app/RuntimePackageLinks.java",
                        FIXTURE / "RestorePackageLinks.java"], check=True)
        subprocess.run(["java", "-cp", base, "io.droyagent.app.RestorePackageLinks", tree], check=True)
        env = {**os.environ, "NODE_PATH": "", "NODE_OPTIONS": "", "DROY_TEST_RELEASE_DIR": str(tree)}
        subprocess.run(["node", "--experimental-import-meta-resolve", FIXTURE / "check-zod.mjs", tree],
                       env=env, cwd=tree, check=True)
        subprocess.run(["node", "--expose-internals", ROOT / "runtime/mobile/tests/profile-memory-active-smoke.mjs"],
                       env=env, cwd=tree, check=True)


if __name__ == "__main__":
    main()
