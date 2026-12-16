"""Official Tink against src/server/file-crypto/tink-stream.ts, both ways.

  docker run --rm -v "$PWD/tests/server/file-crypto:/v" python:3.12-slim \
    sh -c "pip install -q tink==1.16.1 && python /v/vectors.py make > /v/tink-vectors.json"

`make` encrypts with Tink; the tests must reproduce every byte from the same header.
`open <file>` decrypts with Tink what Grafito sealed (seal-for-tink.ts) and prints the result.
"""

import base64, hashlib, io, json, sys

import tink
from tink import cleartext_keyset_handle, streaming_aead
from tink.proto import aes_gcm_hkdf_streaming_pb2, common_pb2, tink_pb2

streaming_aead.register()


class Kept(io.BytesIO):
    """Tink closes what it writes to; keep the bytes."""

    def close(self):
        self.kept = self.getvalue()
        super().close()


def primitive(key, segment):
    message = aes_gcm_hkdf_streaming_pb2.AesGcmHkdfStreamingKey(
        version=0,
        key_value=key,
        params=aes_gcm_hkdf_streaming_pb2.AesGcmHkdfStreamingParams(
            ciphertext_segment_size=segment,
            derived_key_size=32,
            hkdf_hash_type=common_pb2.SHA256,
        ),
    )
    keyset = tink_pb2.Keyset(primary_key_id=1)
    item = keyset.key.add()
    item.key_data.type_url = "type.googleapis.com/google.crypto.tink.AesGcmHkdfStreamingKey"
    item.key_data.value = message.SerializeToString()
    item.key_data.key_material_type = tink_pb2.KeyData.SYMMETRIC
    item.status = tink_pb2.ENABLED
    item.key_id = 1
    item.output_prefix_type = tink_pb2.RAW
    handle = cleartext_keyset_handle.read(tink.BinaryKeysetReader(keyset.SerializeToString()))
    return handle.primitive(streaming_aead.StreamingAead)


def pattern(size):
    return (bytes(range(251)) * (size // 251 + 1))[:size]


def make():
    vectors = []
    small = [0, 1, 71, 72, 73, 183, 184, 185, 1000]  # around the edges of 128-byte segments
    large = [0, 65480, 65481, 131000, 131001, 200000, 8 * 1024 * 1024]  # the real segment size
    for segment, sizes in ((128, small), (65536, large)):
        for size in sizes:
            key = hashlib.sha256(f"key {segment} {size}".encode()).digest()
            aad = f"context {size}".encode()
            out = Kept()
            with primitive(key, segment).new_encrypting_stream(out, aad) as stream:
                stream.write(pattern(size))
            sealed = out.kept
            vectors.append(
                {
                    "segment": segment,
                    "size": size,
                    "key": key.hex(),
                    "aad": aad.hex(),
                    "header": sealed[:40].hex(),
                    "sealedSize": len(sealed),
                    "sealedSha256": hashlib.sha256(sealed).hexdigest(),
                }
            )
    print(json.dumps(vectors, indent=2))


def open_ours(path):
    for item in json.load(open(path)):
        source = io.BytesIO(base64.b64decode(item["sealed"]))
        aad = bytes.fromhex(item["aad"])
        with primitive(bytes.fromhex(item["key"]), item["segment"]).new_decrypting_stream(source, aad) as stream:
            plain = stream.read()
        ok = plain == pattern(item["size"])
        print(item["segment"], item["size"], "ok" if ok else "DIFFERENT")
        if not ok:
            sys.exit(1)


if sys.argv[1] == "make":
    make()
else:
    open_ours(sys.argv[2])
