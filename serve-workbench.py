"""Local-only launcher for the workbench and its DXF importer."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import import_module
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import webbrowser
ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": "workbench.html", "/workbench.html": "workbench.html",
    "/workbench.js": "workbench.js", "/paired-seam.js": "paired-seam.js",
    "/photo-scale.js": "photo-scale.js", "/join-outline.js": "join-outline.js",
    "/owned-piece.js": "owned-piece.js",
    "/stitch-row.js": "stitch-row.js",
    "/photo-outline.js": "photo-outline.js",
    "/paper-control-20261204/leather-photo-reference.pdf":
        "paper-control-20261204/leather-photo-reference.pdf",
    "/automatic-photo-scale-20261207/print-scale-card.pdf":
        "automatic-photo-scale-20261207/print-scale-card.pdf",
    "/automatic-photo-scale-20261207/print-scale-card-a3.pdf":
        "automatic-photo-scale-20261207/print-scale-card-a3.pdf",
}
MAX_DXF = 32 * 1024 * 1024
MAX_ASSEMBLY = 2 * 1024 * 1024
MAX_PHOTO = 32 * 1024 * 1024
RUNTIME_IMPORTS = ("ezdxf", "numpy", "PIL.Image", "shapely.geometry", "scipy.optimize",
                   "pyparsing", "typing_extensions", "fontTools", "defusedxml.ElementTree")


def read_dxf(data):
    from ezdxf.lldxf.const import DXFError
    from prepare_dxf import prepare

    try:
        with TemporaryDirectory(prefix="leather-dxf-") as folder:
            source = Path(folder) / "upload.dxf"
            source.write_bytes(data)
            return prepare(source)
    except DXFError as error:
        raise ValueError("This DXF could not be decoded. Choose an intact original DXF.") from error


def runtime_preflight():
    failed = []
    for module in RUNTIME_IMPORTS:
        try:
            import_module(module)
        except (ImportError, OSError):
            failed.append(module)
    if failed:
        raise ValueError("Missing or unavailable workbench Python dependencies: " + ", ".join(failed)
                         + ". Use the configured workbench Python or follow OFFLINE-STARTUP.md.")
    missing = [name for name in ASSETS.values() if not (ROOT/name).is_file()]
    if not (ROOT/"multiview-20261204"/"reconstruct.py").is_file():
        missing.append("multiview-20261204/reconstruct.py")
    if missing:
        raise ValueError("Workbench files are missing: " + ", ".join(dict.fromkeys(missing))
                         + ". Restore the complete workbench folder, including its nested assets.")


class WorkbenchHandler(BaseHTTPRequestHandler):
    def respond(self, status, data, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def json(self, status, value):
        self.respond(status, json.dumps(value).encode(), "application/json; charset=utf-8")

    def local_address(self):
        return f"127.0.0.1:{self.server.server_port}"

    def do_GET(self):
        asset = ASSETS.get(self.path)
        if self.headers.get("Host") != self.local_address() or not asset:
            self.json(404, {"error": "Not found."})
            return
        mime = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                ".pdf": "application/pdf"}[Path(asset).suffix]
        try:
            data = (ROOT / asset).read_bytes()
        except OSError:
            self.json(503, {"error": "A workbench asset is unavailable. Restore it and reload the page."})
            return
        self.respond(200, data, mime)

    def do_POST(self):
        if (self.path not in ("/import-dxf", "/reconstruct-assembly", "/check-photo-pair", "/check-tag-scale")
                or self.headers.get("Host") != self.local_address()
                or self.headers.get("Origin") != "http://"+self.local_address()):
            self.json(403, {"error": "Use the import controls in the local workbench."})
            return
        if self.path == "/check-photo-pair":
            self.check_photo_pair()
            return
        if self.path == "/check-tag-scale":
            self.check_tag_scale()
            return
        assembly = self.path == "/reconstruct-assembly"
        limit = MAX_ASSEMBLY if assembly else MAX_DXF
        mime = "application/json" if assembly else "application/octet-stream"
        raw_length = self.headers.get("Content-Length", "")
        if (self.headers.get("Content-Type") != mime
                or not raw_length.isdecimal() or not 1 <= int(raw_length) <= limit):
            self.json(413, {"error": "Choose an observations JSON file up to 2 MiB." if assembly
                            else "Choose a DXF smaller than 32 MiB."})
            return
        self.connection.settimeout(12)
        try:
            data = self.rfile.read(int(raw_length))
            if len(data) != int(raw_length):
                raise ValueError("Incomplete file transfer.")
            if assembly:
                from assembly_import import load_assembly

                self.json(200, load_assembly(data))
                return
            project = read_dxf(data)
        except json.JSONDecodeError:
            self.json(422, {"error": "Could not read this observations JSON. Choose an intact assembly observations file."})
            return
        except (OSError, ValueError) as error:
            failure = "Could not read the observations JSON." if assembly else "Could not read that DXF."
            self.json(422, {"error": str(error) if isinstance(error, ValueError) else failure})
            return
        except Exception:
            self.json(422, {"error": "The observations could not be reconstructed." if assembly
                            else "This DXF could not be decoded as a supported pattern."})
            return
        self.json(200, project)

    def check_photo_pair(self):
        raw_length = self.headers.get("Content-Length", "")
        if (self.headers.get("Content-Type") != "application/octet-stream"
                or not raw_length.isdecimal() or not 6 <= int(raw_length) <= 2 * MAX_PHOTO + 4):
            self.json(413, {"error": "Choose two photographs up to 32 MiB each for comparison."})
            return
        self.connection.settimeout(12)
        try:
            data = self.rfile.read(int(raw_length))
            split = 4 + int.from_bytes(data[:4], "big")
            if len(data) != int(raw_length) or not 1 <= split - 4 <= MAX_PHOTO or not 1 <= len(data) - split <= MAX_PHOTO:
                raise ValueError("Incomplete photo pair.")
            from photo_capture_check import check_capture_pairs

            check_capture_pairs({"first": BytesIO(data[4:split]), "second": BytesIO(data[split:])})
        except ValueError as error:
            self.json(422, {"error": str(error)})
            return
        except Exception:
            self.json(422, {"error": "The local capture check could not read both photographs."})
            return
        self.json(200, {"checked": True})

    def check_tag_scale(self):
        raw_length = self.headers.get("Content-Length", "")
        if (self.headers.get("Content-Type") != "application/octet-stream"
                or not raw_length.isdecimal() or not 6 <= int(raw_length) <= MAX_ASSEMBLY + MAX_PHOTO + 4):
            self.json(413, {"error": "Choose a photograph up to 32 MiB for the automatic scale check."})
            return
        self.connection.settimeout(12)
        try:
            data = self.rfile.read(int(raw_length))
            parameters_length = int.from_bytes(data[:4], "big")
            split = 4 + parameters_length
            if (len(data) != int(raw_length) or not 1 <= parameters_length <= MAX_ASSEMBLY
                    or not 1 <= len(data)-split <= MAX_PHOTO):
                raise ValueError("Incomplete photo scale observations.")
            evidence = json.loads(data[4:split])
            # Reuse the same checked routine in both the local CLI and the browser.
            helper = ROOT/"automatic-photo-scale-20261207"/"check_tag_calibration.py"
            env = dict(os.environ)
            with TemporaryDirectory(prefix="leather-tag-scale-") as folder:
                photo = Path(folder)/"capture.image"
                observations = Path(folder)/"observations.json"
                photo.write_bytes(data[split:])
                observations.write_text(json.dumps(evidence), encoding="utf-8")
                args = [str(helper), "--image", str(photo), "--measurements", str(observations)]
                runtime_site = getattr(self.server, "runtime_site", None)
                if runtime_site:
                    bootstrap = ("import runpy,sys;sys.path.insert(0,sys.argv.pop(1));"
                                 "script=sys.argv.pop(1);runpy.run_path(script,run_name='__main__')")
                    command = [sys.executable,"-I","-S","-B","-c",bootstrap,str(runtime_site),*args]
                else:
                    command = [sys.executable,"-B",*args]
                run = subprocess.run(command,
                                     env=env, capture_output=True, text=True, timeout=12)
            if run.returncode == 2 and run.stderr.startswith("Calibration held: "):
                raise ValueError(run.stderr.removeprefix("Calibration held: ").strip()[:240])
            if run.returncode:
                self.json(503, {"error": "The automatic scale checker is unavailable. Use the manual scale card check."})
                return
            self.json(200, json.loads(run.stdout))
        except ValueError as error:
            self.json(422, {"error": str(error)})
        except (OSError, subprocess.SubprocessError):
            self.json(503, {"error": "The automatic scale checker could not finish. Try again or use the manual scale check."})


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--port", type=int, default=0)
    cli.add_argument("--open", action="store_true")
    cli.add_argument("--check", action="store_true", help="Check dependencies and required files without starting a listener.")
    cli.add_argument("--runtime-site", type=Path, help="Use a prepared offline dependency folder.")
    args = cli.parse_args()
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    if args.runtime_site:
        if not args.runtime_site.is_dir():
            cli.exit(2, "Offline runtime folder not found. See OFFLINE-STARTUP.md.\n")
        sys.path.insert(1, str(args.runtime_site.resolve()))
    try:
        runtime_preflight()
    except ValueError as error:
        cli.exit(2, f"{error}\n")
    if args.check:
        print("Workbench dependencies and required files are ready. No listener started.")
        raise SystemExit(0)
    with ThreadingHTTPServer(("127.0.0.1", args.port), WorkbenchHandler) as server:
        server.runtime_site = args.runtime_site.resolve() if args.runtime_site else None
        url = f"http://127.0.0.1:{server.server_port}/"
        print(url, flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
