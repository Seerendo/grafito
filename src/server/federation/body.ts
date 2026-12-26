/** The body of a request, or null when it has none or is longer than that. */
export async function within(request: Request, bytes: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > bytes || !request.body) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > bytes) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
