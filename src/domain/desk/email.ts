/** One address, in lower case, and nothing that could be a second one or a header; or null. */
export function parseEmail(text: string): string | null {
  const address = text.trim().toLowerCase();
  return address.length <= 254 &&
    /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/.test(address)
    ? address
    : null;
}
