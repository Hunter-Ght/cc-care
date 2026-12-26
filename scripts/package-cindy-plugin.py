"""Build or verify the .cindy package shipped with CC Care."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "integrations" / "cindy-cc-care"
FILES = (
    "ghost.json",
    "locales/en.json",
    "locales/zh-CN.json",
    "main.js",
    "node/acp.cjs",
    "node/installed-app.cjs",
    "node/worker.cjs",
    "settings.css",
    "settings.html",
    "settings.js",
)


def expected_files():
    result = {}
    for name in FILES:
        source = PLUGIN / name
        if not source.is_file() or source.is_symlink() or source.resolve() != source:
            raise ValueError(f"Expected regular plugin source: {name}")
        result[name] = source.read_bytes()
    manifest = json.loads(result["ghost.json"])
    if manifest["schemaVersion"] != 3 or manifest["id"] != "cc-care-acp":
        raise ValueError("Unexpected Cindy plugin identity or schema")
    required = [manifest["entry"], manifest["settingsHtml"], manifest["node"]["entry"],
                *manifest["node"]["entries"], *manifest["locales"].values(),
                *(harness["entry"] for harness in manifest["harnesses"])]
    if any(name not in result for name in required):
        raise ValueError("Cindy manifest references an unpackaged file")
    result["LICENSE"] = (ROOT / "LICENSE").read_bytes()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    expected = expected_files()
    if not args.verify:
        args.archive.parent.mkdir(parents=True, exist_ok=True)
        with ZipFile(args.archive, "w") as archive:
            for name, data in sorted(expected.items()):
                info = ZipInfo(name)
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    if args.archive.is_symlink() or not args.archive.is_file():
        raise ValueError("Cindy archive must be a regular file")
    with ZipFile(args.archive) as archive:
        if sorted(archive.namelist()) != sorted(expected):
            raise ValueError("Unexpected files in bundled Cindy plugin")
        for info in archive.infolist():
            if info.file_size != len(expected[info.filename]) or archive.read(info) != expected[info.filename]:
                raise ValueError(f"Bundled Cindy plugin differs from source: {info.filename}")
    print("CC Care Cindy plugin verified")


if __name__ == "__main__":
    main()
