import { Client, type Entry } from "ldapts";
import type { LdapConfig } from "./providers.server";

/**
 * Server-side LDAP/Active Directory verification: use the service account to locate the user,
 * then bind with their DN and supplied password.
 */

export type LdapPerson = { dn: string; uid: string; name: string; email: string | null };

/** Escape LDAP filter values according to RFC 4515. */
export function escapeFilter(value: string): string {
  return value.replace(
    /[\\*()\0]/g,
    (char) => `\\${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

function client(config: LdapConfig): Client {
  return new Client({
    url: config.url,
    timeout: 5000,
    connectTimeout: 5000,
    tlsOptions: config.allowInsecureTls ? { rejectUnauthorized: false } : undefined,
  });
}

async function open(config: LdapConfig): Promise<Client> {
  const connection = client(config);
  if (config.startTls)
    await connection.startTLS(config.allowInsecureTls ? { rejectUnauthorized: false } : {});
  return connection;
}

function first(entry: Entry, attribute: string): string {
  const value = entry[attribute];
  const item = Array.isArray(value) ? value[0] : value;
  if (item === undefined || item === null) return "";
  return Buffer.isBuffer(item) ? item.toString("utf8") : String(item);
}

/** Find a directory user by username using the service account. */
export async function findPerson(config: LdapConfig, username: string): Promise<LdapPerson | null> {
  const connection = await open(config);
  try {
    if (config.bindDn) await connection.bind(config.bindDn, config.bindPassword);
    const filter = config.userFilter.split("{{username}}").join(escapeFilter(username));
    const { searchEntries } = await connection.search(config.baseDn, {
      scope: "sub",
      filter,
      sizeLimit: 2,
      attributes: ["dn", config.nameAttr, config.emailAttr, "uid", "sAMAccountName"],
    });
    if (searchEntries.length !== 1) return null;
    const entry = searchEntries[0]!;
    const uid = first(entry, "uid") || first(entry, "sAMAccountName") || username;
    return {
      dn: entry.dn,
      uid,
      name: first(entry, config.nameAttr) || uid,
      email: first(entry, config.emailAttr).toLowerCase() || null,
    };
  } finally {
    await connection.unbind().catch(() => undefined);
  }
}

/** Verify credentials and return the user, or null on failure. */
export async function authenticate(
  config: LdapConfig,
  username: string,
  password: string,
): Promise<LdapPerson | null> {
  if (!username.trim() || !password) return null;
  const person = await findPerson(config, username.trim());
  if (!person) return null;
  const connection = await open(config);
  try {
    await connection.bind(person.dn, password);
    return person;
  } catch {
    return null;
  } finally {
    await connection.unbind().catch(() => undefined);
  }
}

/** Administration connection test: bind the service account and optionally search for a user. */
export async function testConnection(config: LdapConfig, probeUser: string): Promise<string> {
  const connection = await open(config);
  try {
    if (config.bindDn) await connection.bind(config.bindDn, config.bindPassword);
  } finally {
    await connection.unbind().catch(() => undefined);
  }
  if (!probeUser.trim()) return "Conexión correcta con la cuenta de servicio.";
  const person = await findPerson(config, probeUser.trim());
  if (!person)
    return `Conexión correcta, pero «${probeUser.trim()}» no aparece con ese filtro (o aparece más de una vez).`;
  return `Conexión correcta. Encontrado: ${person.name} (${person.email ?? "sin correo"}) · ${person.dn}`;
}

/** Fallback domain for LDAP accounts without email attributes. */
export const LDAP_MAIL_DOMAIN = "ldap.grafito.app";

/** The email a directory person's account has: theirs, or one made from their username. */
export function ldapEmail(person: LdapPerson): string {
  return person.email ?? `${person.uid.toLowerCase()}@${LDAP_MAIL_DOMAIN}`;
}

/** How many people a directory search returns at most. */
export const DIRECTORY_PAGE = 25;

/** Where a person's names may be, besides the attribute the provider shows. */
const NAME_ATTRS = ["displayName", "givenName", "sn", "cn"];

/** Words of a search that count; the rest would only make the filter longer. */
const SEARCH_WORDS = 6;

/**
 * The filter of a directory search: the provider's user filter with any username, and each word
 * of the text in the username, in one of the names or in the email. So a first and a last name
 * find the person in any order and with others between them. The text is escaped.
 */
export function directoryFilter(
  config: Pick<LdapConfig, "userFilter" | "nameAttr" | "emailAttr">,
  text: string,
): string {
  const user = (value: string) => config.userFilter.split("{{username}}").join(value);
  const attributes = new Map(
    [config.nameAttr, ...NAME_ATTRS, config.emailAttr].map((name) => [name.toLowerCase(), name]),
  );
  const words = text
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .slice(0, SEARCH_WORDS)
    .map((word) => {
      const needle = `*${escapeFilter(word)}*`;
      const named = [...attributes.values()].map((name) => `(${name}=${needle})`).join("");
      return `(|${user(needle)}${named})`;
    });
  return `(&${user("*")}${words.join("")})`;
}

/**
 * Search the directory for people whose username, names or email hold each word of the text, with the
 * service account: the provider's user filter with any username, narrowed to the text. more
 * says the directory had more than DIRECTORY_PAGE.
 */
export async function searchPeople(
  config: LdapConfig,
  text: string,
): Promise<{ people: LdapPerson[]; more: boolean }> {
  const filter = directoryFilter(config, text);
  const connection = await open(config);
  try {
    if (config.bindDn) await connection.bind(config.bindDn, config.bindPassword);
    // Past the limit the directory answers with what it found and a size error, kept as more.
    const { searchEntries } = await connection.search(config.baseDn, {
      scope: "sub",
      filter,
      sizeLimit: DIRECTORY_PAGE + 1,
      attributes: ["dn", config.nameAttr, config.emailAttr, "uid", "sAMAccountName"],
    });
    const people = searchEntries.flatMap((entry) => {
      const uid = first(entry, "uid") || first(entry, "sAMAccountName");
      if (!uid) return [];
      return [
        {
          dn: entry.dn,
          uid,
          name: first(entry, config.nameAttr) || uid,
          email: first(entry, config.emailAttr).toLowerCase() || null,
        },
      ];
    });
    people.sort((a, b) => a.name.localeCompare(b.name));
    return { people: people.slice(0, DIRECTORY_PAGE), more: searchEntries.length > DIRECTORY_PAGE };
  } finally {
    await connection.unbind().catch(() => undefined);
  }
}
