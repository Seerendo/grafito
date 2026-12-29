import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaKind } from "../../src/domain/media.ts";

test("a file is played by its type, or by its name when it has none", () => {
  assert.equal(mediaKind("video/mp4", "clip"), "video");
  assert.equal(mediaKind("audio/mpeg", "nota.mp3"), "audio");
  assert.equal(mediaKind("", "Obra.MKV"), "video");
  assert.equal(mediaKind("application/octet-stream", "obra.avi"), "video");
  assert.equal(mediaKind("", "voz.m4a"), "audio");
  assert.equal(mediaKind("", "acta.txt"), null);
  assert.equal(mediaKind("text/plain", "engaño.mp4"), null);
});
