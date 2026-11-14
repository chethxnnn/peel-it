/**
 * Secret redaction for recipe excerpts (Magic MD section 0.6).
 *
 * Bundle excerpts travel inside the generated MD, which users paste
 * into chat tools - so anything that looks like a credential is masked
 * before it can leave the machine. Pure and deterministic: the same
 * input always produces the same output, and ordinary code passes
 * through untouched.
 *
 * Masked shapes:
 *   - JWTs (three base64url segments starting with eyJ)
 *   - "Bearer <token>" authorisation values
 *   - key/secret/password/token assignments with a quoted value
 *   - long hex runs (32+ chars: hashes, hex-encoded keys)
 *   - long high-entropy base64-ish runs (40+ chars mixing upper,
 *     lower and digit characters, so plain identifiers survive)
 */

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
// The separator group allows an optional closing quote after the key
// so JSON bodies ("api_key": "value") are caught as well as JS-style
// assignments (api_key = "value"). Bodies from real APIs are JSON;
// the JS-only shape let JSON secrets through until the Phase 2 fuzz
// round caught it (15 Nov 2026).
const ASSIGNMENT_PATTERN =
  /\b(api[_-]?key|api[_-]?secret|client[_-]?secret|secret|password|passwd|access[_-]?token|auth[_-]?token|token)\b(["']?\s*[:=]\s*)(["'])([^"']{4,})\3/gi;
const LONG_HEX_PATTERN = /\b[0-9a-fA-F]{32,}\b/g;
const LONG_BASE64_PATTERN = /\b[A-Za-z0-9+/]{40,}={0,2}\b/g;

function looksHighEntropy(run: string): boolean {
  return /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run);
}

const TOKEN_RUN_PATTERN = /[A-Za-z0-9]{16,}/g;
const DASHED_ID_PATTERN = /\b\d{3,}-\d{4,}-\d{4,}(?:-\d+)?\b/g;

/**
 * Scrub identifier-shaped runs out of free text (URLs, paths, excerpts).
 *
 * Lesson from the first live capture audit (14 Nov 2026): stripping
 * query strings is NOT enough. Amazon embeds its session token inside
 * the URL PATH of telemetry beacons (fls-eu.../batch/...:<token>$...)
 * and uses dashed numeric ids (order/session shape 123-1234567-1234567)
 * as path segments. Anything pasted into a chat tool from the MD must
 * not carry live identifiers, so:
 *   - an alphanumeric run of 16+ chars that contains a digit AND an
 *     uppercase letter (or is 24+ chars with a digit) is an id, not a
 *     word: it is cut to its first 4 characters plus "...".
 *   - dashed numeric id shapes are replaced with "[id]".
 * Ordinary words and identifiers survive: they are either shorter,
 * digit-free, or lowercase-only.
 */
export function scrubTokenLike(text: string): string {
  return text
    .replace(TOKEN_RUN_PATTERN, (run) => {
      const hasDigit = /\d/.test(run);
      const hasUpper = /[A-Z]/.test(run);
      if (hasDigit && (hasUpper || run.length >= 24)) {
        return `${run.slice(0, 4)}...`;
      }
      return run;
    })
    .replace(DASHED_ID_PATTERN, '[id]');
}

export function redactSecrets(text: string): string {
  const withoutSecrets = text
    .replace(JWT_PATTERN, '[redacted:jwt]')
    .replace(BEARER_PATTERN, 'Bearer [redacted]')
    .replace(
      ASSIGNMENT_PATTERN,
      (_match, key: string, separator: string, quote: string) =>
        `${key}${separator}${quote}[redacted]${quote}`,
    )
    .replace(LONG_HEX_PATTERN, '[redacted:hex]')
    .replace(LONG_BASE64_PATTERN, (run) =>
      looksHighEntropy(run) ? '[redacted:base64]' : run,
    );
  return scrubTokenLike(withoutSecrets);
}
