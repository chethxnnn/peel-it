/**
 * Storage key masking (Magic MD section 2.7 hardening).
 *
 * Section 2.7 records storage key NAMES, never values, because key
 * names carry the structural signal (what the app stores) without the
 * data. But a name can itself embed a token: single-page apps often
 * key storage by session or client ids, e.g. Amazon's
 * "csa-ctoken-C40QS6ZKX5K9M8M2WX1N". Shipping that verbatim would leak
 * a live identifier into a file the user is encouraged to paste into
 * chat tools. This mask keeps the recognisable prefix and cuts the
 * identifier down to its first 4 characters plus "...".
 *
 * Pure and idempotent: an already-masked key (it contains "...") is
 * returned unchanged, so the mask can be applied at capture time and
 * again at render time with no double-masking.
 */

const SEPARATORS = ['-', '_', ':'];
const MIN_SEGMENT_CHARS = 12;
const MIN_WHOLE_KEY_CHARS = 28;
const ALNUM_SEGMENT = /^[A-Za-z0-9]+$/;

function hasLetterAndDigit(text: string): boolean {
  return /[A-Za-z]/.test(text) && /[0-9]/.test(text);
}

const MIN_BARE_TOKEN_CHARS = 16;

export function maskStorageKey(key: string): string {
  if (key.includes('...')) return key;

  // Whole key is one long mixed alphanumeric blob: it is an id, not a
  // name. Keep only enough to recognise it across captures.
  if (
    key.length >= MIN_WHOLE_KEY_CHARS &&
    ALNUM_SEGMENT.test(key) &&
    hasLetterAndDigit(key)
  ) {
    return `${key.slice(0, 4)}...`;
  }

  // The whole key is a single separator-free token of 16+ chars with a
  // digit and an uppercase letter: an id used AS the key name (Amazon
  // session tokens and its 20-char id keys appear exactly like this).
  if (
    key.length >= MIN_BARE_TOKEN_CHARS &&
    ALNUM_SEGMENT.test(key) &&
    hasLetterAndDigit(key) &&
    /[A-Z]/.test(key)
  ) {
    return `${key.slice(0, 4)}...`;
  }

  // Trailing segment after the last separator looks like an id/token
  // (12+ alphanumeric chars): mask just that segment, keep the name.
  const sepIndex = Math.max(...SEPARATORS.map((s) => key.lastIndexOf(s)));
  if (sepIndex >= 0) {
    const segment = key.slice(sepIndex + 1);
    if (segment.length >= MIN_SEGMENT_CHARS && ALNUM_SEGMENT.test(segment)) {
      return `${key.slice(0, sepIndex + 1)}${segment.slice(0, 4)}...`;
    }
  }

  return key;
}
