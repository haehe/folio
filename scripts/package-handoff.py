"""Assemble a single handoff ZIP from the source tree and the built Windows distribution."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "release"
PROJECT_FILES = (
    ".gitignore", "README.md", "先读我.txt", "package.json", "package-lock.json",
    "index.html", "tsconfig.json", "vite.config.ts", "electron-builder.yml", "LICENSE", "CHANGELOG.md",
)
PROJECT_DIRS = ("docs", "electron", "public", "scripts", "src", "tests")


def project_files():
    for name in PROJECT_FILES:
        yield ROOT / name
    for name in PROJECT_DIRS:
        folder = ROOT / name
        if not folder.is_dir():
            raise FileNotFoundError(folder)
        for file in sorted(folder.rglob("*")):
            if name == "docs" and file.parent == folder and file.name not in {
                "UI开发规范.md", "需求与交付.md", "构建与验收.md", "开发与架构.md",
            }:
                continue
            if file.is_file() and not file.is_symlink() and file.name != ".DS_Store":
                if "__pycache__" not in file.parts and file.suffix != ".pyc":
                    yield file


def build():
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    prefix = f"Folio-{version}/"
    portable = RELEASE / "Folio-Windows-x64.zip"
    output = RELEASE / f"Folio-{version}-Complete.zip"
    if not portable.exists():
        raise SystemExit("请先运行 npm run package:win 生成 Windows 便携版。")

    checksums = {}
    with tempfile.NamedTemporaryFile(dir=RELEASE, prefix=".handoff-", delete=False) as temporary:
        staging = Path(temporary.name)
    try:
        with ZipFile(staging, "w", compression=ZIP_DEFLATED, compresslevel=6) as bundle:
            def include(relative_name, stream):
                if relative_name in checksums:
                    raise ValueError(f"重复的归档路径 {relative_name}")
                digest = hashlib.sha256()
                with bundle.open(prefix + relative_name, "w") as dest:
                    while chunk := stream.read(1024 * 1024):
                        digest.update(chunk)
                        dest.write(chunk)
                checksums[relative_name] = digest.hexdigest()

            with (ROOT / "先读我.txt").open("rb") as guide:
                include("先读我.txt", guide)
            for file in project_files():
                relative = file.relative_to(ROOT).as_posix()
                with file.open("rb") as stream:
                    include("project/" + relative, stream)

            with ZipFile(portable) as windows:
                if "Folio/Folio.exe" not in windows.namelist():
                    raise ValueError("便携版缺少 Folio/Folio.exe")
                packaged = json.loads(windows.read("Folio/resources/app/package.json"))
                if packaged["version"] != version:
                    raise ValueError("Windows 程序与源码版本号不同，请先重建便携版。")
                for entry in windows.infolist():
                    if entry.is_dir():
                        continue
                    path = PurePosixPath(entry.filename)
                    if path.parts[0] != "Folio" or ".." in path.parts or "\\" in entry.filename:
                        raise ValueError(f"无效的便携版路径 {entry.filename}")
                    with windows.open(entry) as stream:
                        include("Windows/" + path.relative_to("Folio").as_posix(), stream)

            manifest = "".join(f"{checksums[name]}  {name}\n" for name in sorted(checksums))
            bundle.writestr(prefix + "SHA256SUMS.txt", manifest.encode("utf-8"))
        os.replace(staging, output)
    finally:
        staging.unlink(missing_ok=True)
    print(f"完整交接包已生成 {output}")
    print(f"已登记 {len(checksums)} 个文件的 SHA-256。")


if __name__ == "__main__":
    build()
