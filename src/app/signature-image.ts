import { clearPaper, inkBounds, isBlank } from "@/domain/signature-image";

/**
 * Turn an uploaded signature (a photo or scan on paper, or a PNG) into a transparent PNG cut to
 * its strokes, as base64. The image only lives in memory, like the original.
 */

/** Longest side kept, enough for a sharp signature in a printed rectangle. */
const MAX_SIDE = 1600;
/** The server refuses images over 500 KB; stay under it. */
const MAX_BYTES = 480_000;

/** The image has nothing that would be seen on the page. */
export class BlankSignature extends Error {}

export async function transparentSignature(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    let scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const blob = await render(bitmap, scale);
      if (blob.size <= MAX_BYTES || attempt === 5) return toBase64(blob);
      scale *= 0.7;
    }
    throw new Error("unreachable");
  } finally {
    bitmap.close();
  }
}

async function render(bitmap: ImageBitmap, scale: number): Promise<Blob> {
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const source = document.createElement("canvas");
  source.width = width;
  source.height = height;
  const context = source.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No 2D canvas");
  context.drawImage(bitmap, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height);
  if (isBlank(pixels.data)) throw new BlankSignature();
  clearPaper(pixels.data, width, height);
  const bounds = inkBounds(pixels.data, width, height) ?? { x: 0, y: 0, width, height };
  const out = document.createElement("canvas");
  out.width = bounds.width;
  out.height = bounds.height;
  out.getContext("2d")?.putImageData(pixels, -bounds.x, -bounds.y);
  return new Promise((resolve, reject) =>
    out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No PNG"))), "image/png"),
  );
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
