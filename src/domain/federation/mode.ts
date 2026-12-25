/**
 * What this installation is in a federation (docs/FEDERATION-DESIGN.md): nothing unless whoever
 * runs the server says so in FEDERATION_MODE. It is not an extension: those can be switched from
 * the administration, and one without a row counts as on.
 */

export const FEDERATION_MODES = ["standalone", "hub", "node"] as const;
export type FederationMode = (typeof FEDERATION_MODES)[number];

export class InvalidFederationMode extends Error {
  constructor(
    value: string,
    name = "FEDERATION_MODE",
    valid: readonly string[] = FEDERATION_MODES,
  ) {
    super(
      `${name}=${value.slice(0, 40)} no es válido: usa ${valid.join(", ")} ` + "o déjalo vacío.",
    );
    this.name = "InvalidFederationMode";
  }
}

/** Empty is standalone. Anything else unknown is an error: guessing could open what was closed. */
export function federationMode(value: string | undefined): FederationMode {
  const given = value?.trim() ?? "";
  if (!given) return "standalone";
  const mode = FEDERATION_MODES.find((item) => item === given);
  if (!mode) throw new InvalidFederationMode(given);
  return mode;
}
