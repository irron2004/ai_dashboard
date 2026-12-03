"""Build a self-contained Windows x64 planner ZIP from the workspace."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import tempfile
from urllib.request import urlretrieve
from zipfile import ZIP_DEFLATED, ZipFile

HERE = Path(__file__).resolve().parent
APP = HERE.parent
NODE = "node-v24.14.1-win-x64"
SHA256 = "6e50ce5498c0cebc20fd39ab3ff5df836ed2f8a31aa093cecad8497cff126d70"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--connection", type=Path, help="Private notebook pairing file to include")
    parser.add_argument("--node-zip", type=Path)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
        stage = Path(tmp).resolve()
        runtime = args.node_zip or stage / "node.zip"
        if not args.node_zip:
            urlretrieve(f"https://nodejs.org/dist/v24.14.1/{NODE}.zip", runtime)
        if hashlib.sha256(runtime.read_bytes()).hexdigest() != SHA256:
            raise ValueError("Windows Node.js archive checksum mismatch")
        subprocess.run(["pnpm", "run", "build"], cwd=APP, check=True)
        server = stage / "planner.mjs"
        subprocess.run([
            "pnpm", "exec", "esbuild", "src/run.ts", "--bundle", "--platform=node",
            "--format=esm", "--target=node24", "--main-fields=module,main",
            '--banner:js=import {createRequire} from "node:module"; const require=createRequire(import.meta.url);',
            "--legal-comments=eof", f"--outfile={server}",
        ], cwd=APP, check=True)
        archive = stage / "planner.zip"
        with ZipFile(archive, "w", ZIP_DEFLATED) as out, ZipFile(runtime) as node_zip:
            for name in ["node.exe", "LICENSE"]:
                out.writestr(f"runtime/{name}", node_zip.read(f"{NODE}/{name}"))
            out.write(server, "server/planner.mjs")
            out.write(HERE / "launch.mjs", "launch.mjs")
            cmd = (HERE / "Start Planner.cmd").read_text().replace("\n", "\r\n")
            out.writestr("Start Planner.cmd", cmd)
            for path in sorted((APP / "dist").rglob("*")):
                if path.is_file():
                    out.write(path, path.relative_to(APP))
            if args.connection:
                out.write(args.connection, "notebook.json")
        archive.replace(args.output)


if __name__ == "__main__":
    main()
