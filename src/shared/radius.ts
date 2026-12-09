/**
 * v1.2: Tailwind's rounded-full is calc(infinity * 1px), which Chrome
 * reports as 3.35544e+07px or 2.68435e+07px. Any radius of 9999px or more
 * is a pill: say so instead of printing the float.
 */
function isPill(part: string): boolean {
  const m = /^(-?[\d.]+(?:e[+-]?\d+)?)px$/i.exec(part.trim());
  return m !== null && Number(m[1]) >= 9999;
}

/** For summaries: "full (9999px)". Mixed values keep their other parts. */
export function prettyRadius(value: string): string {
  const parts = value.trim().split(/\s+/);
  if (parts.length > 0 && parts.every(isPill)) return 'full (9999px)';
  return parts.map((p) => (isPill(p) ? '9999px' : p)).join(' ');
}

/** For CSS declarations: a valid value with a note. */
export function cssRadius(value: string): string {
  const parts = value.trim().split(/\s+/);
  if (parts.length > 0 && parts.every(isPill)) return '9999px /* full */';
  return parts.map((p) => (isPill(p) ? '9999px' : p)).join(' ');
}
