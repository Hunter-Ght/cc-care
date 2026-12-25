"""Verify the actual read-only image contents and saved Finder layout."""
import json
import os
import plistlib
import subprocess
import sys
import tempfile
from pathlib import Path

from ds_store import DSStore

image = Path(sys.argv[1]).resolve(strict=True)
with tempfile.TemporaryDirectory(prefix="cccare-dmg-check-") as folder:
    mount = Path(folder) / "volume"
    mount.mkdir()
    attached = False
    try:
        subprocess.run(
            ["/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", str(mount), str(image)],
            check=True, stdout=subprocess.DEVNULL,
        )
        attached = True
        visible = sorted(p.name for p in mount.iterdir() if not p.name.startswith("."))
        assert visible == ["Applications", "CC Care.app"], visible
        assert (mount / "Applications").is_symlink()
        assert os.readlink(mount / "Applications") == "/Applications"
        app = mount / "CC Care.app"
        assert app.is_dir() and not app.is_symlink()
        subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app)], check=True)
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        with DSStore.open(str(mount / ".DS_Store"), "r") as store:
            assert store["CC Care.app"]["Iloc"] == (140, 120)
            assert store["Applications"]["Iloc"] == (500, 120)
            options = store["."]["icvp"]
            assert options["backgroundType"] == 2
            assert options["iconSize"] == 104
            assert options["textSize"] == 13
            assert options["arrangeBy"] == "none"
            window = store["."]["bwsp"]
            assert window["ShowToolbar"] is False
            assert window["ShowSidebar"] is False
            assert store["."]["icvl"] == (b"type", b"icnv")
        assert list(mount.glob(".background.*")) or (mount / ".background").exists()
        print(json.dumps({"passed": True, "desktopVersion": info["CFBundleShortVersionString"],
                          "visibleItems": visible, "applicationsShortcut": True,
                          "arrowBackground": True, "finderLayoutVerified": True,
                          "appSignatureVerified": True, "rootMarkdownFiles": 0}))
    finally:
        if attached:
            subprocess.run(["/usr/bin/hdiutil", "detach", str(mount)], check=True, stdout=subprocess.DEVNULL)
