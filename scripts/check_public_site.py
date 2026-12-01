"""Check that the built site contains only files intended for publication."""

import json
import re
import sys
from pathlib import Path


root = Path(sys.argv[1])
private_fields = re.compile(r'\b\d{4}-\d{2}-\d{2}\b|"(?:date|dates|firstDate|lastDate|timestamp)"\s*:', re.IGNORECASE)


def read_public_data(path):
    source = (root / path).read_text(encoding="utf-8")
    if private_fields.search(source):
        sys.exit(f"Exact dates or GPS timestamps in public ski data: {path}")
    return json.loads(source)


catalog = read_public_data("ski-data/resorts.json")
expected = {
    ".nojekyll",
    "index.html",
    "favicon.svg",
    "ski-data/resorts.json",
    "vendor/CMUSansSerif.woff2",
    "vendor/CMUSansSerif-Bold.woff2",
    "vendor/bundled-dependencies.LICENSE.md",
    "vendor/cmu-fonts.LICENSE",
    "vendor/fiord.json",
    "vendor/fiord-upstream.LICENSE",
    "vendor/maplibre-gl.css",
    "vendor/maplibre-gl.js",
    "vendor/maplibre.LICENSE",
    "vendor/positron.json",
    "vendor/positron-openfreemap.LICENSE",
    "vendor/positron-upstream.LICENSE",
    "vendor/three.LICENSE",
}
for resort in catalog["resorts"]:
    resort_id = resort["id"]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", resort_id):
        sys.exit(f"Unexpected resort ID in public catalog: {resort_id!r}")
    path = f"ski-data/{resort_id}.json"
    expected.add(path)
    detail = read_public_data(path)
    if set(detail) != {"coordinates", "liftRoutes", "seasons"}:
        sys.exit(f"Unexpected schema in public ski data: {path}")

paths = set()
for path in root.rglob("*"):
    name = path.relative_to(root).as_posix()
    if path.is_symlink():
        sys.exit(f"Symbolic link in public site: {name}")
    if path.is_file():
        paths.add(name)

missing = expected - paths
unexpected = {
    path for path in paths - expected
    if not re.fullmatch(r"assets/[\w.-]+\.(js|css)", path)
}
if missing or unexpected:
    sys.exit(f"Missing public files: {sorted(missing)}\nUnexpected public files: {sorted(unexpected)}")

print(f"Verified {len(paths)} public files for {len(catalog['resorts'])} resorts.")
