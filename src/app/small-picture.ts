import { isPicture, MAX_IMAGE } from "@/domain/vault/app";

/** A picture made small enough to be kept inside the design of an application. */
export async function smallPicture(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    let scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      // Where WebP cannot be written this gives a PNG, which gets there by its size.
      const src = canvas.toDataURL("image/webp", 0.85);
      if (src.length <= MAX_IMAGE && isPicture(src)) return src;
      scale *= 0.75;
    }
    throw new Error("Too large");
  } finally {
    bitmap.close();
  }
}
