import { joinPages, type PageRange } from "../../domain/vault/pdf-text.ts";
import { spawn } from "node:child_process";

/** OCR is an explicit deployment option. No uploaded name ever becomes a command argument. */
export const OCR_BYTES = 12 * 1024 * 1024;
const OUTPUT = 128 * 1024;
const PAGE_COUNT = 3;
const BUDGET_MS = 14_000;
type Language = "spa" | "eng" | "spa+eng";

function language(): Language | null {
  const choice = process.env.GRAFITO_OCR;
  return choice === "eng" || choice === "spa" || choice === "spa+eng" ? choice : null;
}

export function ocrEnabled() {
  return language() !== null;
}

export function scanFormat(bytes: Uint8Array): "pdf" | "image" | null {
  if (!bytes.length || bytes.length > OCR_BYTES) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image";
  const header = Buffer.from(bytes.subarray(0, 8)).toString("latin1");
  if (header === "\x89PNG\r\n\x1a\n") return "image";
  return header.startsWith("%PDF-") ? "pdf" : null;
}

/** Bounded stdin/stdout, one process at a time. Never save temporary originals or log their text. */
async function run(
  binary: "tesseract" | "pdftoppm",
  args: string[],
  bytes: Uint8Array,
  limit: number,
  deadline: number,
): Promise<Buffer | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  return new Promise((resolve) => {
    const child = spawn(
      "/usr/bin/prlimit",
      ["--as=536870912", "--cpu=10", "--fsize=0", "--", `/usr/bin/${binary}`, ...args],
      {
        stdio: ["pipe", "pipe", "ignore"],
        env: {
          OMP_THREAD_LIMIT: "1",
          LANG: "C.UTF-8",
          ...(process.env.TESSDATA_PREFIX ? { TESSDATA_PREFIX: process.env.TESSDATA_PREFIX } : {}),
        },
        timeout: remaining,
        killSignal: "SIGKILL",
      },
    );
    const chunks: Buffer[] = [];
    let total = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.once("error", () => resolve(null));
    child.once("close", (code) => {
      resolve(code === 0 && total <= limit ? Buffer.concat(chunks, total) : null);
    });
    // A malformed input can make the reader stop before the last chunk.
    child.stdin.on("error", () => undefined);
    child.stdin.end(bytes);
  });
}

/** Fallback for textless originals only. Stay within the index job's 30 second lease. */
export async function scanText(bytes: Uint8Array, ranges?: PageRange[]): Promise<string | null> {
  const lang = language();
  const format = scanFormat(bytes);
  if (!lang || !format) return null;
  const deadline = Date.now() + BUDGET_MS;
  const pages: string[] = [];
  for (let page = 1; page <= (format === "pdf" ? PAGE_COUNT : 1); page++) {
    const input =
      format === "pdf"
        ? await run(
            "pdftoppm",
            [
              "-singlefile",
              "-gray",
              "-scale-to",
              "1800",
              "-f",
              String(page),
              "-l",
              String(page),
              "-",
            ],
            bytes,
            4 * 1024 * 1024,
            deadline,
          )
        : bytes;
    if (!input?.length) break;
    const output = await run(
      "tesseract",
      ["stdin", "stdout", "-l", lang, "--dpi", "200"],
      input,
      OUTPUT,
      deadline,
    );
    const text = output?.toString("utf8").trim();
    pages.push(text ?? "");
  }
  return joinPages(pages, format === "pdf" ? ranges : undefined, true) || null;
}
