/** Every reason one instance gives another for refusing a message, with its HTTP status. */
export const FEDERATION_ERRORS = {
  invalid_message: { status: 400, retryable: false },
  invalid_payload: { status: 400, retryable: false },
  unsupported_operation: { status: 400, retryable: false },
  bad_signature: { status: 401, retryable: false },
  unknown_key: { status: 401, retryable: false },
  clock_skew: { status: 401, retryable: false },
  expired: { status: 401, retryable: true },
  invalid_invite: { status: 403, retryable: false },
  suspended: { status: 403, retryable: false },
  revoked: { status: 403, retryable: false },
  capability_not_delegated: { status: 403, retryable: false },
  above_ceiling: { status: 403, retryable: false },
  out_of_scope: { status: 403, retryable: false },
  policy_denied: { status: 403, retryable: false },
  replayed: { status: 409, retryable: false },
  idempotency_conflict: { status: 409, retryable: false },
  precondition_failed: { status: 409, retryable: false },
  stale: { status: 409, retryable: true },
  duplicate_instance: { status: 409, retryable: false },
  too_large: { status: 413, retryable: false },
  incompatible_protocol: { status: 426, retryable: false },
  rate_limited: { status: 429, retryable: true },
  busy: { status: 503, retryable: true },
} as const;

export type FederationErrorCode = keyof typeof FEDERATION_ERRORS;
