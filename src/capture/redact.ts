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
const ASSIGNMENT_PATTERN =
  /\b(api[_-]?key|api[_-]?secret|client[_-]?secret|secret|password|passwd|access[_-]?token|auth[_-]?token)\b(\s*[:=]\s*)(["'])([^"']{4,})\3/gi;
const LONG_HEX_PATTERN = /\b[0-9a-fA-F]{32,}\b/g;
const LONG_BASE64_PATTERN = /\b[A-Za-z0-9+/]{40,}={0,2}\b/g;

function looksHighEntropy(run: string): boolean {
  return /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run);
}

export function redactSecrets(text: string): string {
  return text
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
}
