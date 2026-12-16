"""Build deterministic experimental wheels from hash-verified upstream sources.

Standard library only. No algorithm changes, extension compilation or fake modules.
"""
import ast
import base64
import csv
import difflib
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "ui/public/experiments/pyodide-qc"
SOURCES = {
    "saqc.whl": ("https://files.pythonhosted.org/packages/52/04/c2e0ab85668bffe5a680cb16fba7706f6b19cc703a35284d919a15d7496e/saqc-2.7.0.post3-py3-none-any.whl", "9dda31736343bd859539df64ebe630601453f7fa309b7ea8ccc8661a8db5fb21"),
    "fastdtw-0.3.4.tar.gz": ("https://files.pythonhosted.org/packages/99/43/30f2d8db076f216b15c10db663b46e22d1750b1ebacd7af6e62b83d6ab98/fastdtw-0.3.4.tar.gz", "2350fa6ec36bcad186eaf81f46eff35181baf04e324f522de8aeb43d0243f64f"),
}


def source(name, cache):
    url, digest = SOURCES[name]
    path = cache / name
    if not path.exists():
        path.write_bytes(urllib.request.urlopen(url).read())
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Source hash mismatch: {name}")
    return data


def wheel(name, files):
    info = name.removesuffix("-py3-none-any.whl") + ".dist-info"
    files[info + "/WHEEL"] = b"Wheel-Version: 1.0\nGenerator: istsos-pyodide-experiment\nRoot-Is-Purelib: true\nTag: py3-none-any\n"
    record = io.StringIO()
    writer = csv.writer(record, lineterminator="\n")
    for path, data in sorted(files.items()):
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
        writer.writerow([path, "sha256=" + digest, len(data)])
    writer.writerow([info + "/RECORD", "", ""])
    files[info + "/RECORD"] = record.getvalue().encode()
    target = OUT / "wheels" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for path, data in sorted(files.items()):
            entry = zipfile.ZipInfo(path, (2026, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            z.writestr(entry, data)
    return {"filename": name, "sha256": hashlib.sha256(target.read_bytes()).hexdigest()}


def insert_after_docstring(text, method, body):
    tree = ast.parse(text)
    node = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == method)
    assert isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant)
    lines = text.splitlines(keepends=True)
    lines.insert(node.body[0].end_lineno, body)
    return "".join(lines)


def main():
    cache = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/tmp")
    cache.mkdir(parents=True, exist_ok=True)
    archive = tarfile.open(fileobj=io.BytesIO(source("fastdtw-0.3.4.tar.gz", cache)))
    files = {"fastdtw/" + name: archive.extractfile("fastdtw-0.3.4/fastdtw/" + name).read()
             for name in ["__init__.py", "fastdtw.py"]}
    info = "fastdtw-0.3.4+python1.dist-info"
    files[info + "/METADATA"] = b"Metadata-Version: 2.1\nName: fastdtw\nVersion: 0.3.4+python1\nSummary: Unchanged upstream 0.3.4 pure Python fallback\nLicense: MIT\nRequires-Dist: numpy\n\nOriginal source: https://github.com/slaypni/fastdtw/tree/v0.3.4\n"
    files[info + "/LICENSE"] = (Path(__file__).parent / "licenses/fastdtw-MIT.txt").read_bytes()
    built = [wheel("fastdtw-0.3.4+python1-py3-none-any.whl", files)]

    z = zipfile.ZipFile(io.BytesIO(source("saqc.whl", cache)))
    old, new = "saqc-2.7.0.post3.dist-info", "saqc-2.7.0.post3+pyodide1.dist-info"
    files = {p.replace(old, new): z.read(p) for p in z.namelist() if not p.endswith(("/RECORD", "/WHEEL"))}
    path = "saqc/funcs/tools.py"
    original = text = files[path].decode()
    for line in ["import tkinter as tk\n", "from saqc.lib.selectionGUI import MplScroller, SelectionOverlay\n"]:
        assert text.count(line) == 1
        text = text.replace(line, "")
    text = insert_after_docstring(text, "flagByClick", '''        if mpl.get_backend().lower() == "agg" and not _TEST_MODE:
            raise RuntimeError("flagByClick requires an interactive Matplotlib backend")
        try:
            import tkinter as tk
            from saqc.lib.selectionGUI import MplScroller, SelectionOverlay
        except ImportError as error:
            raise RuntimeError("flagByClick requires Tkinter and a desktop GUI") from error
''')
    text = insert_after_docstring(text, "plot", '''        if not path and ax is None and mpl.get_backend().lower() == "agg":
            raise RuntimeError("Interactive plot unavailable with Agg; supply a path or axes")
''')
    ast.parse(text)
    files[path] = text.encode()
    # Assert no other Python source differs from the upstream wheel.
    assert [p for p in z.namelist() if p.endswith(".py") and z.read(p) != files[p]] == [path]
    files[new + "/METADATA"] = files[new + "/METADATA"].replace(b"Version: 2.7.0.post3\n", b"Version: 2.7.0.post3+pyodide1\n", 1)
    built.append(wheel("saqc-2.7.0.post3+pyodide1-py3-none-any.whl", files))
    (Path(__file__).parent / "saqc-tools.patch").write_text("".join(difflib.unified_diff(original.splitlines(True), text.splitlines(True), fromfile="upstream/saqc/funcs/tools.py", tofile="headless/saqc/funcs/tools.py")))
    manifest = {"sources": {name: {"url": url, "sha256": digest} for name, (url, digest) in SOURCES.items()}, "wheels": built,
                "fastdtwLicenseRevision": "ea13ae2e6761f056623ff1d3ac6c71fcf4f94497"}
    # Serve exact current service code, never an edited experiment copy.
    for name in ["historical.py", "engine.py", "test_engine.py"]:
        (OUT / name).write_bytes((ROOT / "qc-service" / name).read_bytes())
    manifest["pythonSources"] = {name: hashlib.sha256((OUT / name).read_bytes()).hexdigest()
                                 for name in ["historical.py", "engine.py", "test_engine.py", "benchmark.py", "desktop.py"]}
    for name in ["native-equivalence.json", "native-benchmark.json", "native-desktop.json"]:
        artifact = Path(__file__).parent / "results" / name
        if artifact.exists() and artifact.stat().st_size:
            (OUT / name).write_bytes(artifact.read_bytes())
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
