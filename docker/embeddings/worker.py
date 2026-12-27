"""Optional local encoder. Accept only bounded, prefixed text batches on a private socket."""

import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["ORT_DISABLE_TELEMETRY"] = "1"  # Before the import: it reads it then.

import numpy as np
import onnxruntime as ort
from tokenizers import Padding, Tokenizer, Truncation


def load():
    ort.disable_telemetry_events()
    tokenizer = Tokenizer.from_file("tokenizer.json")
    tokenizer.padding = Padding(pad_id=1, pad_token="<pad>")
    tokenizer.truncation = Truncation(max_length=128)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    model = ort.InferenceSession(
        "model_quantized.onnx", options, providers=["CPUExecutionProvider"]
    )
    return tokenizer.compile(), model


def encode(texts):
    records = tokenizer.encode_batch(texts)
    mask = np.array([record.attention_mask for record in records], dtype=np.int64)
    inputs = {
        "input_ids": np.array([record.ids for record in records], dtype=np.int64),
        "attention_mask": mask,
        "token_type_ids": np.zeros_like(mask),
    }
    states = model.run(["last_hidden_state"], inputs)[0]
    pooled = (states * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1, keepdims=True)
    return (pooled / np.linalg.norm(pooled, axis=1, keepdims=True)).round(7).tolist()


class Encoder(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass  # Never log request content, URLs or results.

    def do_POST(self):
        if self.path != "/embed" or self.headers.get("Content-Type") != "application/json":
            return self.send_error(404)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 96 * 1024:
                return self.send_error(413)
            texts = json.loads(self.rfile.read(size))
            if not isinstance(texts, list) or not 1 <= len(texts) <= 16:
                return self.send_error(400)
            if any(not isinstance(t, str) or len(t) > 800 or
                   not t.startswith(("query: ", "passage: ")) for t in texts):
                return self.send_error(400)
            content = json.dumps(encode(texts), allow_nan=False).encode()
        except Exception:
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


if __name__ == "__main__":
    tokenizer, model = load()
    if sys.argv[1:] == ["--check"]:  # While the image is built: it loads, pads and truncates.
        vectors = encode(["query: agua", "passage: " + "agua " * 150])
        sys.exit([len(vector) for vector in vectors] != [384, 384])
    host = "0.0.0.0" if sys.argv[1:] == ["--container"] else "127.0.0.1"
    HTTPServer((host, 8765), Encoder).serve_forever()
