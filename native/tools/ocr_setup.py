"""Fetch build headers and optional, local-only OCR weights. Never reads notes."""
import hashlib, json
from pathlib import Path
import requests

tools = Path(__file__).resolve().parents[1] / ".tools"
def fetch(dest, url, digest=""):
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and (not digest or hashlib.sha256(dest.read_bytes()).hexdigest() == digest):
        return
    print(dest.name, flush=True)
    response = requests.get(url, timeout=100)
    response.raise_for_status()
    if digest and hashlib.sha256(response.content).hexdigest() != digest:
        raise ValueError(f"Bad checksum for {dest.name}")
    dest.write_bytes(response.content)

for name in ("onnxruntime_c_api.h", "onnxruntime_cxx_api.h", "onnxruntime_float16.h", "onnxruntime_cxx_inline.h"):
    fetch(tools/"ort"/name, "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.22.0/include/onnxruntime/core/session/"+name)
manifest = json.loads((tools.parents[1]/"scripts/licenses/model.json").read_bytes())
base = manifest["repository"]+"/resolve/"+manifest["revision"]+"/"
for name, digest in manifest["sha256"].items():
    fetch(tools/"model"/name,base+name,digest)
