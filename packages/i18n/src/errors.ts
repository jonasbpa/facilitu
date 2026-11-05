/**
 * Translation keys for API error codes (`@facilitoo/contracts`). The API sends a code and params;
 * clients render `t(errorKey(error.code), error.params)`.
 */
export function errorKey<Code extends string>(code: Code): `errors:${Code}` {
  return `errors:${code}`;
}

/** Translation key for a field-level validation issue code. */
export function validationKey<Code extends string>(code: Code): `errors:validation.${Code}` {
  return `errors:validation.${code}`;
}
