/** One address, in lower case, and nothing that could be a second one or a header; or null. */
export function parseEmail(text: string): string | null {
  const address = text.trim().toLowerCase();
  return address.length <= 254 &&
    /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/.test(address)
    ? address
    : null;
}

/** The mailbox behind an address: many servers leave out what follows a «+», and Gmail the dots. */
export function mailboxOf(address: string): string {
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1).replace(/^googlemail\.com$/, "gmail.com");
  const user = address.slice(0, at).replace(/(?<=.)\+.*$/, "");
  return `${domain === "gmail.com" ? user.replaceAll(".", "") : user}@${domain}`;
}
