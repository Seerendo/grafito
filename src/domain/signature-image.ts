/**
 * Signature images before stamping: the paper behind a scanned or photographed signature becomes
 * transparent, the empty margins are cut off, and the result fits its rectangle without being
 * stretched. Pure functions over RGBA pixels, so the browser and the tests share them.
 */

export type Rect = { x: number; y: number; width: number; height: number };

/** Contrast with the paper below which a pixel is paper, and above which it is solid ink. */
const PAPER = 28;
const INK = 110;
/** Alpha under which a pixel counts as empty when the margins are cut. */
const EMPTY = 16;
/** Luminance from which a border can be paper; a darker one is part of the picture. */
const LIGHT = 128;
/** Channel value from which an opaque pixel cannot be told from a white page. */
const WHITE = 245;

/**
 * The largest rectangle with the image's proportions that fits inside box, centred in it.
 * A signature is never stretched, cut or drawn outside its rectangle.
 */
export function fitInBox(imageWidth: number, imageHeight: number, box: Rect): Rect {
  if (!(imageWidth > 0) || !(imageHeight > 0) || !(box.width > 0) || !(box.height > 0))
    return { ...box };
  const scale = Math.min(box.width / imageWidth, box.height / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

/** True when the image already carries its own transparency (a PNG with an alpha channel). */
export function hasTransparency(rgba: Uint8ClampedArray): boolean {
  let clear = 0;
  for (let index = 3; index < rgba.length; index += 4) if (rgba[index]! < 250) clear += 1;
  return clear > rgba.length / 4 / 100;
}

/** The paper colour: the median of the border pixels, which a signature rarely touches. */
export function paperColor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): [number, number, number] {
  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];
  const take = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    reds.push(rgba[at]!);
    greens.push(rgba[at + 1]!);
    blues.push(rgba[at + 2]!);
  };
  for (let x = 0; x < width; x += 1) {
    take(x, 0);
    take(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    take(0, y);
    take(width - 1, y);
  }
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 255;
  };
  return [median(reds), median(greens), median(blues)];
}

/**
 * Make the paper transparent in place. Each pixel's alpha follows how much darker it is than the
 * paper; its colour is taken back out of the paper blend, so the edges of the strokes keep the
 * ink's colour instead of a pale halo. An image with its own transparency is left as it is, and
 * so is one that would lose everything: a dark background is no paper, and strokes too faint to
 * tell from theirs are better stamped with it than not at all.
 */
export function clearPaper(rgba: Uint8ClampedArray, width: number, height: number): void {
  if (width < 1 || height < 1 || hasTransparency(rgba)) return;
  const [pr, pg, pb] = paperColor(rgba, width, height);
  const paper = luminance(pr, pg, pb);
  if (paper < LIGHT) return;
  const original = rgba.slice();
  let visible = false;
  for (let at = 0; at < rgba.length; at += 4) {
    const r = rgba[at]!;
    const g = rgba[at + 1]!;
    const b = rgba[at + 2]!;
    const contrast = paper - luminance(r, g, b);
    const alpha = Math.min(1, Math.max(0, (contrast - PAPER) / (INK - PAPER)));
    if (alpha === 0) {
      rgba[at] = 0;
      rgba[at + 1] = 0;
      rgba[at + 2] = 0;
      rgba[at + 3] = 0;
      continue;
    }
    const unblend = (value: number, under: number) =>
      Math.min(255, Math.max(0, Math.round((value - under * (1 - alpha)) / alpha)));
    rgba[at] = unblend(r, pr);
    rgba[at + 1] = unblend(g, pg);
    rgba[at + 2] = unblend(b, pb);
    rgba[at + 3] = Math.round(alpha * 255);
    if (rgba[at + 3]! > EMPTY) visible = true;
  }
  if (!visible) rgba.set(original);
}

/** Nothing of the image would be seen on a white page: all of it transparent or white. */
export function isBlank(rgba: Uint8ClampedArray): boolean {
  for (let at = 0; at < rgba.length; at += 4) {
    if (rgba[at + 3]! <= EMPTY) continue;
    if (rgba[at]! < WHITE || rgba[at + 1]! < WHITE || rgba[at + 2]! < WHITE) return false;
  }
  return true;
}

/**
 * The part of the image that holds the signature, with a margin of pad pixels, or null when the
 * image is empty. Cutting the empty margins lets the strokes fill the rectangle.
 */
export function inkBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  pad = 2,
): Rect | null {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (rgba[(y * width + x) * 4 + 3]! <= EMPTY) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  const x = Math.max(0, left - pad);
  const y = Math.max(0, top - pad);
  return {
    x,
    y,
    width: Math.min(width, right + pad + 1) - x,
    height: Math.min(height, bottom + pad + 1) - y,
  };
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}
