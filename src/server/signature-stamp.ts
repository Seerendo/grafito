import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, type PDFImage } from "pdf-lib";
import { boxToPdf, type SignatureBox } from "../domain/signature-box.ts";
import { fitInBox } from "../domain/signature-image.ts";

const MAX_IMAGE = 500_000;

/** Decode base64 signature images only in memory. Return big when oversized or null when unusable. */
export function decodeSignatureImage(raw: string): Uint8Array | "big" | null {
  const data = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").replace(/\s/g, "");
  if (!data) return null;
  if (data.length > 700_000) return "big";
  const bytes = Buffer.from(data, "base64");
  if (bytes.byteLength > MAX_IMAGE) return "big";
  if (bytes.byteLength < 32) return null;
  return new Uint8Array(bytes);
}

export async function pdfPageCount(pdfBytes: Uint8Array): Promise<number> {
  try {
    return (await PDFDocument.load(pdfBytes)).getPageCount();
  } catch {
    throw new Error("No se pudo estampar la firma en el PDF.");
  }
}

/** Detect PNG/JPEG from bytes rather than browser-provided names. */
export function imageKind(bytes: Uint8Array): "png" | "jpg" | null {
  if (
    bytes.length > 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return "png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

/** Alpha above which a pixel of the image can be seen; as EMPTY in domain/signature-image.ts. */
const EMPTY = 16;

/** Whether an embedded image has any pixel to see: one without a mask always does. */
async function showsSomething(pdf: PDFDocument, image: PDFImage): Promise<boolean> {
  await image.embed();
  const drawn = pdf.context.lookup(image.ref);
  if (!(drawn instanceof PDFRawStream)) return true;
  const mask = drawn.dict.lookup(PDFName.of("SMask"));
  if (!(mask instanceof PDFRawStream)) return true;
  return decodePDFRawStream(mask)
    .decode()
    .some((alpha) => alpha > EMPTY);
}

/** Stamp the image and return a new PDF. Callers must not persist the source image. */
export async function stampSignature(
  pdfBytes: Uint8Array,
  image: Uint8Array,
  box: SignatureBox,
): Promise<Uint8Array> {
  const kind = imageKind(image);
  if (!kind) throw new Error("La firma tiene que ser una imagen PNG o JPEG.");
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(pdfBytes);
  } catch {
    throw new Error("No se pudo estampar la firma en el PDF.");
  }
  if (box.page < 1 || box.page > pdf.getPageCount())
    throw new Error("El recuadro no cabe en la página.");
  const page = pdf.getPage(box.page - 1);
  if (!page) throw new Error("El recuadro no cabe en la página.");
  const crop = page.getCropBox();
  const placed = boxToPdf(box, crop.width, crop.height, page.getRotation().angle);
  let seen = true;
  try {
    const embedded = kind === "png" ? await pdf.embedPng(image) : await pdf.embedJpg(image);
    seen = await showsSomething(pdf, embedded);
    if (seen) {
      page.drawImage(embedded, signaturePlacement(embedded.width, embedded.height, crop, placed));
      return await pdf.save();
    }
  } catch {
    throw new Error("No se pudo estampar la firma en el PDF.");
  }
  // Never a request that reads "signed" over a page where nothing shows.
  throw new Error("Esa imagen está en blanco: no se vería en la página.");
}

/** Where the image goes: inside the rectangle, centred, keeping its proportions. */
export function signaturePlacement(
  imageWidth: number,
  imageHeight: number,
  crop: { x: number; y: number },
  placed: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const fit = fitInBox(imageWidth, imageHeight, placed);
  return { x: crop.x + fit.x, y: crop.y + fit.y, width: fit.width, height: fit.height };
}
