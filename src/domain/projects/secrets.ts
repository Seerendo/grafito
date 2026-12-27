/**
 * Whether a text seems to carry a password or a key, to ask before it is saved where others read
 * it. A help, not a guard: it knows some common shapes and misses the rest.
 */

const SHAPES = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/,
  /\bBearer\s+[\w.~+/-]{20,}=*/i,
];

/** «password=…», «contraseña: …»; the value is looked at below. */
const NAMED =
  /(?<![a-z])(password|passwd|pwd|contraseña|contrasena|secret|api[_-]?key)\b["']?\s*([:=])\s*("[^"]*"|'[^']*'|\S+)/giu;
/** user:password@ in a connection string. */
const CONNECTION = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]+)@/gi;

/** Written in place of one: «****», «<la tuya>», «${DB_PASS}». */
const MASK = /^(?:[*•·.x#?_-]+|<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|%[^%]+%)$/i;

const unquoted = (value: string) => value.replace(/^["']+|["'.,;]+$/g, "");

/** A real one looks like code: after «=», or with a figure, a sign, or capitals inside. */
function looksValue(value: string, sign: string): boolean {
  const clean = unquoted(value);
  if (clean.length < 6 || MASK.test(clean)) return false;
  return (
    sign === "=" || /[\d\W_]/u.test(clean.replace(/[áéíóúüñ]/giu, "")) || /.\p{Lu}/u.test(clean)
  );
}

export function looksSecret(text: string): boolean {
  if (SHAPES.some((shape) => shape.test(text))) return true;
  for (const [, , sign, value] of text.matchAll(NAMED))
    if (value && sign && looksValue(value, sign)) return true;
  for (const [, password] of text.matchAll(CONNECTION))
    if (password && !MASK.test(password)) return true;
  return false;
}

/** Most this reads of a file before it is uploaded. */
export const TEXT_LIMIT = 1024 * 1024;

const TEXT_NAME =
  /\.(txt|log|md|csv|tsv|json|ya?ml|toml|ini|conf|cfg|env|properties|xml|sh|bash|ps1|bat|cmd|py|js|ts|sql|pem|key|crt)$|^\.env/i;

/** A file that is text and small enough to be looked at before it goes up. */
export const isSmallText = (file: { name: string; type: string; size: number }): boolean =>
  file.size < TEXT_LIMIT &&
  (/^text\/|\/(json|xml|x-yaml|yaml|toml|x-sh|javascript|sql)$/i.test(file.type) ||
    TEXT_NAME.test(file.name));
