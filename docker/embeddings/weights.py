"""Fetch and verify the two fixed model files at build time. No inference or document access."""

import hashlib
from pathlib import Path
from shutil import copyfileobj
from urllib.request import urlopen

REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78"
BASE = f"https://huggingface.co/Xenova/multilingual-e5-small/resolve/{REVISION}/"
FILES = {
    "onnx/model_quantized.onnx": "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
    "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
}

if __name__ == "__main__":
    for name, expected in FILES.items():
        dest = Path(name).name
        with urlopen(BASE + name, timeout=120) as response, open(dest + ".part", "wb") as out:
            copyfileobj(response, out)
        with open(dest + ".part", "rb") as src:
            if hashlib.file_digest(src, "sha256").hexdigest() != expected:
                raise SystemExit(f"Checksum mismatch for {name}")
        Path(dest + ".part").replace(dest)
