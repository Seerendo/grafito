/**
 * PDF.js's modern build calls recent built-ins with no fallback: Map's getOrInsertComputed,
 * Math.sumPrecise, Promise.try and withResolvers, URL.parse, and Uint8Array's base64 and hex
 * methods. A browser that lacks one of them (an Edge or Chrome a few versions behind, an older
 * Safari or Firefox ESR) cannot show any PDF with it, so it gets the legacy build, which brings
 * its own polyfills. `scope` is globalThis; tests pass a stand-in.
 */
export function modernPdfJs(scope: typeof globalThis = globalThis): boolean {
  const has = (owner: unknown, name: string) =>
    typeof (owner as Record<string, unknown> | undefined)?.[name] === "function";
  return (
    has(scope.Map?.prototype, "getOrInsertComputed") &&
    has(scope.Math, "sumPrecise") &&
    has(scope.Promise, "try") &&
    has(scope.Promise, "withResolvers") &&
    has(scope.URL, "parse") &&
    has(scope.Uint8Array, "fromBase64") &&
    has(scope.Uint8Array?.prototype, "toBase64") &&
    has(scope.Uint8Array?.prototype, "toHex")
  );
}
